import { useEffect, useState } from 'react'
import type { AuthState } from '../../../shared/types'
import { api } from '../api'
import type { Toast } from '../App'
import { IconCheck, IconKey, IconRefresh, IconWarn } from './icons'

export default function AuthView({ notify }: { notify: (t: string, d?: string, k?: Toast['kind']) => void }) {
  const [auth, setAuth] = useState<AuthState>({
    vk: { authorized: false }, dion: { authorized: false }
  })
  const [busy, setBusy] = useState(false)

  const refresh = async () => {
    try { setAuth(await api.getAuth()) } catch (e) { notify('Не удалось получить состояние авторизации', String(e), 'err') }
  }
  useEffect(() => {
    refresh()
    const off = api.onEvent('auth', () => refresh())
    return () => off()
  }, [])

  const start = async () => {
    setBusy(true)
    notify('Открыто окно авторизации DION', 'Завершите вход в открывшемся окне.', 'info')
    try {
      await api.startDionAuth()
      await refresh()
      notify('DION авторизован', undefined, 'ok')
    } catch (e) {
      await refresh()
      notify('Авторизация не завершена', String(e), 'err')
    } finally { setBusy(false) }
  }

  const logout = async () => {
    try {
      await api.logoutDion()
      await refresh(); notify('Сессия сброшена', undefined, 'ok')
    } catch (e) { notify('Не удалось сбросить сессию', String(e), 'err') }
  }

  const s = auth.dion

  return (
    <>
      <div className="section-head">
        <div>
          <h1 className="view-title">Авторизация</h1>
          <div className="view-desc">Единый вход DION для CSQTT и SRTP</div>
        </div>
      </div>

      <div className="auth-grid">
        <section className="card auth-card">
          <div className="auth-head">
            <div className="auth-logo dion">D</div>
            <div>
              <div className="auth-name">DION</div>
              <div className="auth-state">
                {s.authorized ? <span className="text-green">✓ Авторизован</span> : <span className="text-muted">Не авторизован</span>}
                {s.login && ` · ${s.login}`}
              </div>
            </div>
          </div>
          <p className="auth-note">
            Войдите в аккаунт DION один раз — приложение создаёт временную комнату для звонка и подключает
            гостя к TURN-мосту. Токены хранятся в защищённом хранилище и обновляются сами.
            DION не использует VK-логин и капчу.
          </p>
          {s.expiresAt && (
            <div className="hint mono">Действует до: {new Date(s.expiresAt).toLocaleString('ru-RU')}</div>
          )}
          <div className="flex" style={{ marginTop: 18 }}>
            <button className={'btn ' + (s.authorized ? '' : 'btn-primary')} disabled={busy}
              onClick={start}>
              <IconKey size={16} />{busy ? 'Открытие…' : s.authorized ? 'Войти повторно' : 'Авторизоваться'}
            </button>
            {s.authorized && <button className="btn btn-ghost" onClick={logout}>Выйти</button>}
            <div className="spacer" />
            <button className="icon-btn" onClick={refresh} title="Обновить"><IconRefresh /></button>
          </div>
        </section>
      </div>

      <div className="card card-pad" style={{ marginTop: 18 }}>
        <div className="flex"><IconCheck size={17} style={{ color: 'var(--green)' }} />
          <b className="text-sm">Один вход для обоих протоколов</b></div>
        <p className="card-sub" style={{ margin: '8px 0 0' }}>
          И CSQTT, и SRTP используют одну сессию DION. VK-авторизация не требуется.
        </p>
      </div>
      <div className="card card-pad" style={{ marginTop: 14, borderColor: 'rgba(251,191,36,.28)' }}>
        <div className="flex"><IconWarn size={17} style={{ color: 'var(--amber)' }} />
          <b className="text-sm">Сроки сеанса</b></div>
        <p className="card-sub" style={{ margin: '8px 0 0' }}>
          DION создаёт новую комнату через 55 минут или раньше по сроку guest JWT.
          При повторном входе сохранённая сессия очищается — можно войти в другой аккаунт.
        </p>
      </div>
    </>
  )
}
