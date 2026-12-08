import { useEffect, useState } from 'react'
import type { AppSettings } from '../../../shared/types'
import { api } from '../api'
import type { Toast } from '../App'

const defaults: AppSettings = {
  theme: 'dark', autoStart: false, startMinimized: false, checkUpdates: true,
  manualCaptcha: false, useVkAccount: false, useDion: true, multiThread: true,
  trustedWifi: { enabled: false, flowConnect: false, ssids: [] },
  engine: { mode: 'native' }
}

export default function SettingsView({ notify }: { notify: (t: string, d?: string, k?: Toast['kind']) => void }) {
  const [settings, setSettings] = useState<AppSettings>(defaults)
  useEffect(() => {
    api.getSettings().then(s => { if (s) setSettings({ ...defaults, ...s }) })
      .catch(e => notify('Не удалось загрузить настройки', String(e), 'err'))
  }, [notify])

  const save = async () => {
    try {
      await api.saveSettings(settings)
      notify('Настройки сохранены', undefined, 'ok')
    } catch (e) { notify('Не удалось сохранить настройки', String(e), 'err') }
  }

  const toggle = (key: keyof AppSettings) => setSettings(s => ({ ...s, [key]: !s[key] }))

  const setTheme = async (theme: 'dark' | 'light') => {
    setSettings(s => ({ ...s, theme }))
    document.documentElement.dataset.theme = theme
    // Persist immediately: the window theme changes at once, so the stored
    // value must not lag behind until "Сохранить".
    try {
      const current = await api.getSettings()
      await api.saveSettings({ ...current, theme })
    } catch { /* keep the visual change */ }
  }

  return (
    <>
      <div className="section-head">
        <div><h1 className="view-title">Настройки</h1><div className="view-desc">Внешний вид и запуск</div></div>
        <button className="btn btn-primary" onClick={save}>Сохранить</button>
      </div>

      <div className="grid-2">
        <section className="card card-pad">
          <div className="card-title">Приложение</div>
          <p className="card-sub">Тема и запуск вместе с Windows</p>
          <div className="field">
            <label>Тема</label>
            <select className="select" value={settings.theme === 'light' ? 'light' : 'dark'}
              onChange={e => setTheme(e.target.value as 'dark' | 'light')}>
              <option value="dark">Тёмная</option><option value="light">Светлая</option>
            </select>
          </div>
          <label className="toggle"><input type="checkbox" checked={settings.autoStart} onChange={() => toggle('autoStart')} />
            <span className="switch" /><span className="toggle-text">Запускать вместе с Windows</span></label>
          <label className="toggle"><input type="checkbox" checked={settings.startMinimized} onChange={() => toggle('startMinimized')} />
            <span className="switch" /><span className="toggle-text">Сворачивать в трей при запуске</span></label>
        </section>

        <section className="card card-pad">
          <div className="card-title">Как работает подключение</div>
          <p className="card-sub">CSQTT и SRTP работают через DION</p>
          <div className="hint" style={{ lineHeight: 1.7 }}>
            • Вход один раз — DION (вкладка «Авторизация»).<br />
            • Транспорт — UDP через релей DION.<br />
            • Сетевой движок — встроенный Go-мост.<br />
            • Сервер и клиентов настраиваются во вкладке «Сервер».
          </div>
        </section>
      </div>
      <div style={{ height: 20 }} />
    </>
  )
}
