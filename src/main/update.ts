import { app, dialog, shell } from 'electron'
import { warn } from './logger'

// Repository used for update checks. Change it when the public repo exists.
export const UPDATE_REPO = 'letstune/letstune'
export const TELEGRAM_URL = 'https://t.me/lets_tune'

export function versionNewer(latest: string, current: string): boolean {
  const a = latest.replace(/^v/, '').split('.').map(n => Number(n.replace(/\D.*/, '')) || 0)
  const b = current.replace(/^v/, '').split('.').map(n => Number(n.replace(/\D.*/, '')) || 0)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) > (b[i] ?? 0)) return true
    if ((a[i] ?? 0) < (b[i] ?? 0)) return false
  }
  return false
}

export interface UpdateInfo {
  available: boolean
  version?: string
  url?: string
  notes?: string
  current: string
}

/** Checks GitHub Releases. Shows a dialog only when asked (startup). */
export async function checkForUpdates(atStartup: boolean): Promise<UpdateInfo> {
  const current = app.getVersion()
  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`,
      { headers: { 'User-Agent': 'LetsTune', Accept: 'application/vnd.github+json' }, signal: controller.signal })
    clearTimeout(timeout)
    if (!res.ok) return { available: false, current }
    const data = await res.json() as { tag_name?: string; html_url?: string; body?: string }
    const latest = data.tag_name ?? ''
    const available = !!latest && versionNewer(latest, current)
    if (available && atStartup) {
      const { response } = await dialog.showMessageBox({
        type: 'info', title: 'LetsTune',
        message: `Доступна новая версия ${latest}`,
        detail: `У вас ${current}. Скачать обновление?`,
        buttons: ['Скачать', 'Позже'], defaultId: 0, cancelId: 1
      })
      if (response === 0 && data.html_url) shell.openExternal(data.html_url)
    }
    return { available, version: latest, url: data.html_url, notes: data.body, current }
  } catch (e) {
    warn('update', `Проверка обновлений недоступна: ${String(e)}`)
    return { available: false, current }
  }
}
