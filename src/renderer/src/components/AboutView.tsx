import { useState } from 'react'
import { api } from '../api'
import type { Toast } from '../App'
import { IconGlobe, IconRefresh } from './icons'
import logo from '../assets/logo.png'

const TG_URL = 'https://t.me/lets_tune'

export default function AboutView({ notify }: { notify: (t: string, d?: string, k?: Toast['kind']) => void }) {
  const [checking, setChecking] = useState(false)
  const version = __APP_VERSION__

  const check = async () => {
    setChecking(true)
    try {
      const info = await api.checkUpdate()
      if (info.available) {
        notify(`Доступна версия ${info.version}`, 'Откройте страницу релиза, чтобы скачать обновление.', 'ok')
        if (info.url) api.openExternal(info.url)
      } else {
        notify('Обновлений нет', `Установлена версия ${version}.`, 'info')
      }
    } catch (e) {
      notify('Не удалось проверить обновления', String(e), 'err')
    } finally { setChecking(false) }
  }

  return (
    <>
      <div className="section-head">
        <div><h1 className="view-title">О приложении</h1><div className="view-desc">LetsTune для Windows</div></div>
      </div>

      <div className="grid-2">
        <section className="card card-pad">
          <div className="flex" style={{ gap: 14 }}>
            <div className="brand-mark" style={{ width: 46, height: 46 }}><img src={logo} alt="LetsTune" /></div>
            <div>
              <div style={{ fontSize: 18, fontWeight: 600, letterSpacing: '-.3px' }}>LetsTune</div>
              <div className="hint mono">Windows · версия {version}</div>
            </div>
          </div>
          <p className="card-sub" style={{ marginTop: 16 }}>
            Клиент для подключения к серверам LetsTune. Основан на открытом проекте
            <b> VBridge</b> (GPL-3.0) — протокольное ядро и серверная часть взяты оттуда.
          </p>
          <div className="flex" style={{ marginTop: 6 }}>
            <button className="btn" onClick={() => api.openExternal(TG_URL)}>
              <IconGlobe size={16} />Telegram-канал
            </button>
            <button className="btn" disabled={checking} onClick={check}>
              <IconRefresh size={16} />{checking ? 'Проверка…' : 'Проверить обновление'}
            </button>
          </div>
        </section>

        <section className="card card-pad">
          <div className="card-title">Ссылки</div>
          <p className="card-sub">Новости и обновления</p>
          <div className="list">
            <button className="list-item" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={() => api.openExternal(TG_URL)}>
              <div className="item-icon"><IconGlobe size={17} /></div>
              <div className="item-main">
                <div className="item-name">Telegram-канал LetsTune</div>
                <div className="item-meta">t.me/lets_tune</div>
              </div>
            </button>
            <button className="list-item" style={{ textAlign: 'left', cursor: 'pointer' }}
              onClick={() => api.openExternal('https://github.com/prodject/VBridge')}>
              <div className="item-icon"><IconGlobe size={17} /></div>
              <div className="item-main">
                <div className="item-name">VBridge (основа проекта)</div>
                <div className="item-meta">github.com/prodject/VBridge · GPL-3.0</div>
              </div>
            </button>
          </div>
          <div className="hint" style={{ marginTop: 14 }}>
            Проверка обновлений выполняется автоматически при запуске приложения.
          </div>
        </section>
      </div>
      <div style={{ height: 20 }} />
    </>
  )
}
