import { execFile } from 'child_process'
import { app } from 'electron'
import { info, warn } from './logger'

const TASK = 'LetsTune'

/**
 * Autostart must run elevated (the VPN adapter needs admin), so it is a
 * logon scheduled task with highest privileges instead of an HKCU Run entry
 * (which always starts unelevated and shows a UAC prompt).
 */
export function applyAutostart(enabled: boolean): void {
  if (process.platform !== 'win32') return
  const exe = process.env['PORTABLE_EXECUTABLE_FILE'] || process.execPath
  const args = enabled
    ? ['/Create', '/TN', TASK, '/TR', `"${exe}" --hidden`, '/SC', 'ONLOGON', '/RL', 'HIGHEST', '/F']
    : ['/Delete', '/TN', TASK, '/F']
  execFile('schtasks', args, { windowsHide: true }, (err, _stdout, stderr) => {
    if (err && enabled) warn('autostart', String(stderr || err))
    else info('autostart', enabled ? 'Автозапуск: задача создана (с правами админа)' : 'Автозапуск: задача удалена')
  })
  // Never keep a second, non-elevated Run entry.
  try { app.setLoginItemSettings({ openAtLogin: false }) } catch { /* ignore */ }
}
