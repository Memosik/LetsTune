import { exec } from 'child_process'
import { info, warn } from './logger'

function run(cmd: string): Promise<{ ok: boolean; out: string }> {
  return new Promise(resolve => exec(cmd, { windowsHide: true }, (err, stdout, stderr) =>
    resolve({ ok: !err, out: (stdout || stderr || '').toString() })))
}

/** On Windows, `net session` only succeeds for elevated processes. */
export async function isElevated(): Promise<boolean> {
  if (process.platform !== 'win32') return true
  const r = await run('net session')
  return r.ok
}

/**
 * Launch an elevated copy of LetsTune. Returns true if the elevated process
 * was actually started (UAC accepted). For portable builds we must restart the
 * ORIGINAL outer exe (PORTABLE_EXECUTABLE_FILE) so extraction stays valid.
 */
export async function relaunchElevated(): Promise<boolean> {
  if (process.platform !== 'win32') return true
  if (await isElevated()) return true

  const target = process.env['PORTABLE_EXECUTABLE_FILE'] || process.execPath
  const args = process.argv.slice(1).filter(a => a !== '--elevated')
  const quotedTarget = target.replace(/'/g, "''")
  const quotedArgs = args.map(a => `'${a.replace(/'/g, "''")}'`).join(',')
  const ps = `Start-Process -Verb RunAs -FilePath '${quotedTarget}' -ArgumentList @(${quotedArgs}${args.length ? ',' : ''}'--elevated')`
  info('app', 'Запрос прав администратора (UAC)…')
  const r = await run(`powershell -NoProfile -WindowStyle Hidden -Command "${ps.replace(/"/g, '\\"')}"`)
  if (!r.ok) {
    warn('app', `Повышение отклонено/не удалось: ${r.out.trim()}`)
    return false
  }
  return true
}
