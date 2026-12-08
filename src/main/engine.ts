import { spawn, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import type { ConnectionStatus } from '../shared/types'
import { err, info, ok, warn } from './logger'
import { getSettings } from './store'

export interface EngineBackend {
  connect(config: Record<string, unknown>): Promise<void>
  disconnect(): Promise<void>
  status(): Promise<ConnectionStatus>
  setBypass(enabled: boolean): Promise<void>
  call(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>
  stop(): Promise<void>
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void }

/**
 * Talks to the bundled Go bridge over newline-delimited JSON on stdin/stdout.
 * The bridge implements the same command set as the Apple/Android connector.
 */
export class NativeEngine implements EngineBackend {
  private proc?: ChildProcess
  private pending = new Map<number, Pending>()
  private seq = 1
  private buffer = ''
  private onNotification?: (event: string, data: unknown) => void
  private startPromise?: Promise<void>

  constructor(private binary: string, onNotification?: (event: string, data: unknown) => void, private cwd?: string) {
    this.onNotification = onNotification
  }

  async ensureStarted(): Promise<void> {
    if (this.proc && !this.proc.killed) return
    if (this.startPromise) return this.startPromise
    this.startPromise = new Promise<void>((resolve, reject) => {
      info('engine', `Запуск ${this.binary}`)
      const proc = spawn(this.binary, ['--rpc=stdio'], { windowsHide: true, cwd: this.cwd })
      this.proc = proc
      proc.stdout?.on('data', chunk => {
        this.buffer += chunk.toString()
        const lines = this.buffer.split('\n')
        this.buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) continue
          this.handleLine(line)
        }
      })
      proc.stderr?.on('data', chunk => warn('engine', chunk.toString().trim()))
      proc.on('exit', code => {
        err('engine', `Движок завершился с кодом ${code}`)
        this.proc = undefined
        this.startPromise = undefined
        for (const p of this.pending.values()) p.reject(new Error('Движок остановлен'))
        this.pending.clear()
      })
      proc.on('error', e => { err('engine', String(e)); reject(e) })
      // The bridge sends a ready notification when its RPC loop is live.
      const timer = setTimeout(() => resolve(), 1500)
      const notify = this.onNotification
      this.onNotification = (event, data) => {
        if (event === 'ready') { clearTimeout(timer); resolve() }
        notify?.(event, data)
      }
    })
    return this.startPromise
  }

  private handleLine(line: string) {
    let msg: Record<string, unknown>
    try { msg = JSON.parse(line) } catch { warn('engine', `Некорректный ответ: ${line.slice(0, 120)}`); return }
    if (msg.event && typeof msg.event === 'string') {
      this.onNotification?.(msg.event, msg.data)
      return
    }
    const id = msg.id as number
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    if (msg.error) pending.reject(new Error(String(msg.error)))
    else pending.resolve(msg.result)
  }

  async call(method: string, params: unknown = {}, timeoutMs = 120000): Promise<unknown> {
    await this.ensureStarted()
    const id = this.seq++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.proc?.stdin?.write(JSON.stringify({ id, method, params }) + '\n')
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new Error(`Таймаут команды ${method}`))
        }
      }, timeoutMs)
    })
  }

  connect(config: Record<string, unknown>) { return this.call('connect', config).then(() => undefined) }
  disconnect() { return this.call('disconnect').then(() => undefined) }
  async status() {
    const r = await (this.call('status') as Promise<Record<string, unknown>>)
    return {
      state: r.state as ConnectionStatus['state'],
      startedAt: r.started_at as number | undefined,
      connections: Number(r.workers ?? 0),
      trafficIn: Number(r.down ?? 0),
      trafficOut: Number(r.up ?? 0),
      relayIp: (r.relay_ip as string) || undefined,
      bypass: !!r.bypass,
      error: (r.error as string) || undefined
    }
  }
  setBypass(enabled: boolean) { return this.call('bypass', { enabled }).then(() => undefined) }

  async stop() {
    this.proc?.kill()
    this.proc = undefined
    this.startPromise = undefined
  }
}

/** Demo backend used until the Go bridge binary is available. */
export class SimulatedEngine implements EngineBackend {
  private state: ConnectionStatus = { state: 'disconnected' }
  private timer?: NodeJS.Timeout

  async connect(config: Record<string, unknown>) {
    const name = String(config.name ?? 'Профиль')
    this.state = { state: 'connecting', profileName: name }
    this.timer = setTimeout(() => {
      this.state = {
        ...this.state, state: 'connected', startedAt: Date.now(), connections: Number(config.num_conns ?? 16),
        relayIp: '203.0.113.10', pings: { cloudflare: 24, google: 31, yandex: 18 },
        trafficIn: 0, trafficOut: 0
      }
      ok('vpn', `Подключён профиль ${name}`)
    }, 2200)
  }
  async disconnect() {
    clearTimeout(this.timer)
    this.state = { state: 'disconnected' }
    info('vpn', 'Отключён')
  }
  async status() { return { ...this.state } }
  async setBypass(enabled: boolean) { this.state = { ...this.state, bypass: enabled } }
  async call(method: string, params?: unknown, _timeoutMs?: number) { return { method, params } }
  async stop() { clearTimeout(this.timer) }
}

let backend: EngineBackend

export function getEngine(onNotification?: (event: string, data: unknown) => void): EngineBackend {
  if (backend) return backend
  const settings = getSettings()
  const binDir = app.isPackaged
    ? join(process.resourcesPath, 'engine', 'bin')
    : join(app.getAppPath(), 'engine', 'bin')
  const binaryPath = join(binDir, 'vbridge-engine.exe')
  if (settings.engine.mode === 'native' && existsSync(binaryPath)) {
    backend = new NativeEngine(binaryPath, onNotification, binDir)
  } else {
    warn('engine', `Go-мост не найден (${binaryPath}) — включён демо-режим`)
    backend = new SimulatedEngine()
  }
  return backend
}

export function stopEngine() { return backend?.stop() }
