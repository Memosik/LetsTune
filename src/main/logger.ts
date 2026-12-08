import { BrowserWindow } from 'electron'
import type { LogLevel, LogEntry } from '../shared/types'
import { getLogs, setLogs } from './store'

export function log(level: LogLevel, tag: string, message: string) {
  const entry: LogEntry = { time: Date.now(), level, tag, message }
  setLogs([...getLogs(), entry])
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
