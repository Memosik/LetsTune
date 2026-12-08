import { useEffect, useState } from 'react'
import type { ConnectionStatus, VpnProfile } from '../../../shared/types'
import { api } from '../api'
import type { Toast } from '../App'
import {
  IconBolt, IconCheck, IconDownload, IconGlobe, IconPlay,
  IconShield, IconStop, IconWarn
} from './icons'

interface Props {
  status: ConnectionStatus
  profile?: VpnProfile
  profiles: VpnProfile[]
  onRefresh: () => Promise<void>
  notify: (title: string, desc?: string, kind?: Toast['kind']) => void
  onPick: (id: string) => void
}

const stateLabel: Record<string, string> = {
  disconnected: 'НЕ ПОДКЛЮЧЕНО',
  connecting: 'ПОДКЛЮЧЕНИЕ',
  connected: 'ПОДКЛЮЧЕНО',
  disconnecting: 'ОТКЛЮЧЕНИЕ',
  error: 'ОШИБКА'
}

function fmtDuration(ms: number) {
  const s = Math.floor(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return [h, m, sec].map(n => String(n).padStart(2, '0')).join(':')
}

function fmtBytes(n?: number) {
  if (!n) return '0 МБ'
  if (n > 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} ГБ`
  return `${(n / 1024 ** 2).toFixed(1)} МБ`
}

export default function ConnectionView({ status, profile, profiles, onRefresh, notify, onPick }: Props) {
  const [now, setNow] = useState(Date.now())
  const [busy, setBusy] = useState(false)
  const [elevated, setElevated] = useState(true)

  useEffect(() => {
    api.isElevated?.().then(setElevated).catch(() => setElevated(true))
  }, [])

  const restartElevated = async () => {
    try {
      await api.relaunchElevated()
      notify('Перезапуск от администратора', 'Подтвердите UAC — приложение перезапустится.', 'info')
    } catch (e) { notify('Не удалось повысить права', String(e), 'err') }
  }

  useEffect(() => {
    if (status.state !== 'connected') return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [status.state])

  const connected = status.state === 'connected'
  const busyState = status.state === 'connecting' || status.state === 'disconnecting'
  const progress = connected ? 440 : busyState ? 250 : 0

  const toggle = async () => {
    if (busy) return
    if (status.state === 'connecting' || status.state === 'disconnecting') return
    setBusy(true)
    try {
      if (connected) {
        await api.disconnect()
        notify('Отключено', undefined, 'ok')
      } else {
        if (!profile) { notify('Нет профиля', 'Сначала добавьте профиль на вкладке «Профили».', 'err'); return }
        await api.connect(profile.id)
        notify('Подключение запущено', profile.name)
      }
      await onRefresh()
    } catch (e) {
      notify('Ошибка подключения', String(e), 'err')
    } finally { setBusy(false) }
  }

  return (
    <>
      <div className="section-head">
        <div>
          <h1 className="view-title">Подключение</h1>
          <div className="view-desc">Мост TURN → WireGuard через ваш сервер</div>
        </div>
        <div className="flex">
          <span className="eyebrow">Профиль</span>
          <div className="flex">
            <select className="select" style={{ width: 220, height: 34, padding: '0 10px' }}
              value={profile?.id ?? ''} onChange={e => onPick(e.target.value)}>
              {profiles.length === 0 && <option value="">Нет профилей</option>}
              {profiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        </div>
      </div>

      {!elevated && (
        <div className="card card-pad" style={{ marginBottom: 16, borderColor: 'rgba(251,191,36,.45)' }}>
          <div className="flex">
            <IconWarn size={17} style={{ color: 'var(--amber)' }} />
            <b className="text-sm">Нужны права администратора</b>
            <div className="spacer" />
            <button className="btn btn-sm btn-primary" onClick={restartElevated}>Перезапустить от администратора</button>
          </div>
          <div className="hint" style={{ marginTop: 8 }}>
            Без прав невозможно создать VPN-адаптер и маршруты — подключение не заработает.
          </div>
        </div>
      )}

      <div className="hero-grid">
        <section className="card hero">
          <div className="hero-body">
            <div className="ring-wrap">
              <svg className={'ring ' + (connected ? 'connected' : busyState ? 'busy' : '')} viewBox="0 0 160 160">
                <circle className="ring-track" cx="80" cy="80" r="70" />
                <circle className="ring-progress" cx="80" cy="80" r="70"
                  style={{ strokeDashoffset: 440 - progress }} />
              </svg>
              <div className="ring-center">
                <IconShield className="ring-shield" size={38} />
                <span className="ring-state">{stateLabel[status.state] ?? status.state}</span>
              </div>
            </div>
            <div className="hero-profile">{profile?.name ?? 'Профиль не выбран'}</div>
            <div className="hero-meta">
              {profile ? `${(profile.provider ?? 'srtp').toUpperCase()} · DION` : 'Добавьте профиль, чтобы подключиться'}
            </div>
            {status.error && <div className="hint text-red" style={{ marginTop: 10 }}>{status.error}</div>}
            {connected && status.startedAt && (
              <div className="hero-timer">Сеанс <b>{fmtDuration(now - status.startedAt)}</b></div>
            )}
            <div className="hero-actions">
              <button className="btn btn-primary" onClick={toggle} disabled={busy || busyState} style={{ width: '100%' }}>
                {connected ? <IconStop size={16} /> : <IconPlay size={16} />}
                {connected ? 'Отключить' : busyState ? 'Подождите…' : 'Подключить'}
              </button>
            </div>
          </div>
        </section>

        <section className="card card-pad">
          <div className="card-title">Телеметрия</div>
          <p className="card-sub">Состояние канала в реальном времени</p>
          <div className="stat-grid">
            <div className="stat">
              <div className="stat-label">Соединения</div>
              <div className="stat-value accent">{status.connections ?? 0}</div>
              <div className="stat-foot">TURN-потоки</div>
            </div>
            <div className="stat">
              <div className="stat-label">Состояние</div>
              <div className="stat-value">{connected ? 'активно' : busyState ? 'подключение' : 'нет'}</div>
              <div className="stat-foot">сессия</div>
            </div>
            <div className="stat">
              <div className="stat-label">Приём</div>
              <div className="stat-value">{fmtBytes(status.trafficIn)}</div>
              <div className="stat-foot">входящий трафик</div>
            </div>
            <div className="stat">
              <div className="stat-label">Передача</div>
              <div className="stat-value">{fmtBytes(status.trafficOut)}</div>
              <div className="stat-foot">исходящий трафик</div>
            </div>
          </div>
        </section>
      </div>

      <div className="quick-grid">
        <button className="quick" onClick={() => window.dispatchEvent(new CustomEvent('vbridge:navigate', { detail: 'auth' }))}>
          <IconGlobe size={19} />
          <div><div className="quick-title">Авторизация</div><div className="quick-desc">DION</div></div>
        </button>
        <button className="quick" onClick={() => window.dispatchEvent(new CustomEvent('vbridge:navigate', { detail: 'server' }))}>
          <IconDownload size={19} />
          <div><div className="quick-title">Сервер</div><div className="quick-desc">Клиенты и развёртывание</div></div>
        </button>
      </div>

      {status.state === 'error' && (
        <div className="card card-pad" style={{ marginTop: 18, borderColor: 'rgba(248,113,113,.4)' }}>
          <div className="flex"><IconWarn size={17} style={{ color: 'var(--red)' }} />
            <b className="text-sm">Подключение прервано</b></div>
          <div className="hint" style={{ marginTop: 8 }}>{status.error}</div>
          <div className="hint" style={{ marginTop: 6 }}>Проверьте авторизацию VK/DION и доступность сервера, затем повторите попытку.</div>
        </div>
      )}
      <div style={{ height: 6 }} />
      <span style={{ display: 'none' }}><IconBolt /><IconCheck /></span>
    </>
  )
}
