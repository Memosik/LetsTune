import { BrowserWindow } from 'electron'
import type { LogLevel, LogEntry } from '../shared/types'
import { getLogs, setLogs } from './store'

// The store writes the whole journal to disk synchronously. Writing on every
// engine line stalls the main process (and with it the UI), so entries are
// buffered and flushed once.
let buffer: LogEntry[] = []
let flushTimer: NodeJS.Timeout | null = null

function flush() {
  flushTimer = null
  if (buffer.length === 0) return
  const pending = buffer
  buffer = []
  try {
    setLogs([...getLogs(), ...pending].slice(-1000))
  } catch (e) {
    console.error('log flush failed', e)
  }
}

export function flushLogs() {
  if (flushTimer) clearTimeout(flushTimer)
  flush()
}

function scheduleFlush() {
  if (flushTimer) return
  flushTimer = setTimeout(flush, 1000)
}

export function log(level: LogLevel, tag: string, message: string) {
  const entry: LogEntry = { time: Date.now(), level, tag, message }
  buffer.push(entry)
  if (buffer.length > 200) flush()
  else scheduleFlush()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('event:log', entry)
  }
  const prefix = `[${new Date(entry.time).toISOString()}][${tag}]`
  if (level === 'err') console.error(prefix, message)
  else if (level === 'warn') console.warn(prefix, message)
  else console.log(prefix, message)
}

export const info = (tag: string, msg: string) => log('info', tag, msg)
export const ok = (tag: string, msg: string) => log('ok', tag, msg)
export const warn = (tag: string, msg: string) => log('warn', tag, msg)
export const err = (tag: string, msg: string) => log('err', tag, msg)
