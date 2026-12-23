import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConnState, ConnectionStatus, LogEntry, VpnProfile } from '../../shared/types'
import { api } from './api'
import {
  IconBolt, IconKey, IconLayers, IconList, IconPlug, IconServer, IconSettings,
  IconChevron, IconMin, IconMax, IconClose, IconGlobe
} from './components/icons'
import ConnectionView from './components/ConnectionView'
import ProfilesView from './components/ProfilesView'
import ServerView from './components/ServerView'
import AuthView from './components/AuthView'
import SettingsView from './components/SettingsView'
import LogView from './components/LogView'
import AboutView from './components/AboutView'
import logo from './assets/logo.png'

type Tab = 'connection' | 'profiles' | 'server' | 'auth' | 'settings' | 'logs' | 'about'

const nav: { id: Tab; label: string; icon: typeof IconPlug }[] = [
  { id: 'connection', label: 'Подключение', icon: IconPlug },
  { id: 'profiles', label: 'Профили', icon: IconLayers },
  { id: 'server', label: 'Сервер', icon: IconServer },
  { id: 'auth', label: 'Авторизация', icon: IconKey },
  { id: 'settings', label: 'Настройки', icon: IconSettings },
  { id: 'logs', label: 'Журнал', icon: IconList },
  { id: 'about', label: 'О приложении', icon: IconGlobe }
]

export interface Toast { id: number; title: string; desc?: string; kind?: 'ok' | 'err' | 'info' }

export default function App() {
  const [tab, setTab] = useState<Tab>('connection')
  const [status, setStatus] = useState<ConnectionStatus>({ state: 'disconnected' })
  const [profiles, setProfiles] = useState<VpnProfile[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [toasts, setToasts] = useState<Toast[]>([])

  const notify = useCallback((title: string, desc?: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random()
    setToasts(t => [...t, { id, title, desc, kind }])
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 4500)
  }, [])

  const refreshSeq = useRef(0)
  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current
    try {
      const [s, p, sel, l] = await Promise.all([
        api.getStatus(), api.getProfiles(), api.getSelectedProfile(), api.getLogs()
      ])
      // A slower earlier refresh must not overwrite a newer list (that is how
      // deleted/duplicated profiles briefly reappeared in the UI).
      if (seq !== refreshSeq.current) return
      setStatus(s)
      setProfiles(p)
      setSelectedId(sel)
      setLogs(l)
    } catch (e) {
      notify('Не удалось загрузить состояние', String(e), 'err')
    }
  }, [notify])

  useEffect(() => {
    refresh()
    // Multilink subscriptions refresh silently on startup (owner edits reach us here).
    api.refreshSubscriptions().then(() => refresh()).catch(() => {})
    api.getSettings().then(s => {
      document.documentElement.dataset.theme = s.theme === 'light' ? 'light' : 'dark'
    }).catch(() => {})
    const navigate = (e: Event) => setTab((e as CustomEvent<string>).detail as Tab)
    window.addEventListener('vbridge:navigate', navigate)
    const offs = [
      api.onEvent('status', payload => setStatus(prev => (JSON.stringify(prev) === JSON.stringify(payload) ? prev : payload as ConnectionStatus))),
      api.onEvent('log', payload => {
        const l = payload as LogEntry
        // Journal shows critical errors only.
        if (l.level !== 'err') return
        setLogs(prev => [...prev.slice(-499), l])
        notify(l.tag, l.message, 'err')
      }),
      api.onEvent('profiles', () => refresh()),
      api.onEvent('navigate', payload => setTab(payload as Tab))
    ]
    const poll = setInterval(async () => {
      try {
        const s = await api.getStatus()
        setStatus(prev => (JSON.stringify(prev) === JSON.stringify(s) ? prev : s))
      } catch { /* ignore */ }
    }, 2000)
    return () => {
      offs.forEach(off => off())
      window.removeEventListener('vbridge:navigate', navigate)
      clearInterval(poll)
    }
  }, [refresh, notify])

  const selected = profiles.find(p => p.id === selectedId)
  const active = nav.find(n => n.id === tab)!

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><img src={logo} alt="LetsTune" /></div>
          <div>
            <div className="brand-name">LetsTune</div>
            <div className="brand-sub">{__APP_VERSION__}</div>
          </div>
        </div>
        <nav className="nav">
          {nav.map(item => {
            const Icon = item.icon
            return (
              <button key={item.id} className={'nav-item' + (tab === item.id ? ' active' : '')}
                onClick={() => setTab(item.id)}>
                <Icon className="nav-icon" size={18} />
                <span>{item.label}</span>
                {item.id === 'logs' && logs.length > 0 && <span className="spacer" />}
              </button>
            )
          })}
        </nav>
        <div className="sidebar-foot">
          <div className="tray-hint">Свернуть в трей — подключение продолжит работать.</div>
          <button className="btn btn-ghost btn-sm btn-wide" onClick={() => api.hideToTray()}>
            Скрыть в трей
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar-title">{active.label}</div>
          <div className="topbar-spacer" />
          <button className="profile-picker" onClick={() => setTab('profiles')} title="Выбрать профиль">
            <IconLayers size={15} />
            <span>{selected?.name ?? 'Нет профиля'}</span>
            <IconChevron className="chev" size={14} />
          </button>
          <StatusPill state={status.state} />
          <div className="window-controls">
            <button className="win-btn" title="Свернуть" onClick={() => api.minimize()}><IconMin /></button>
            <button className="win-btn" title="Развернуть" onClick={() => api.maximize()}><IconMax /></button>
            <button className="win-btn close" title="Закрыть" onClick={() => api.close()}><IconClose /></button>
          </div>
        </header>

        <main className="content">
          <div className="content-inner">
            {tab === 'connection' && <ConnectionView status={status} profile={selected} profiles={profiles}
              onRefresh={refresh} notify={notify} onPick={id => { api.selectProfile(id); refresh() }} />}
            {tab === 'profiles' && <ProfilesView profiles={profiles} selectedId={selectedId}
              onRefresh={refresh} notify={notify} onSelect={id => { api.selectProfile(id); refresh() }} />}
            {tab === 'server' && <ServerView notify={notify} />}
            {tab === 'auth' && <AuthView notify={notify} />}
            {tab === 'settings' && <SettingsView notify={notify} />}
            {tab === 'logs' && <LogView logs={logs} onClear={async () => { await api.clearLogs(); refresh() }} />}
            {tab === 'about' && <AboutView notify={notify} />}
          </div>
        </main>
      </div>

      <div className="toast-stack">
        {toasts.map(t => (
          <div key={t.id} className={'toast ' + (t.kind ?? '')}>
            <div className="toast-title">{t.title}</div>
            {t.desc && <div className="toast-desc">{t.desc}</div>}
          </div>
        ))}
      </div>
    </div>
  )
}

function StatusPill({ state }: { state: ConnState }) {
  const cls = state === 'connected' ? 'on' : state === 'disconnected' ? 'off' : 'busy'
  const text = {
    disconnected: 'отключён', connecting: 'подключение…',
    connected: 'подключён', disconnecting: 'отключение…', error: 'ошибка'
  }[state]
  return <div className="status-pill"><i className={'dot ' + cls} />{text}</div>
}

export { IconBolt }
