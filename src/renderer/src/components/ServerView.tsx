import { memo, useEffect, useRef, useState } from 'react'
import type { OwnerSubscription, ServerConfig, SubscriptionEntry, SrtpClient } from '../../../shared/types'
import { api } from '../api'
import type { Toast } from '../App'
import { IconBolt, IconClose, IconCopy, IconEye, IconEyeOff, IconPlus, IconRefresh, IconServer, IconTrash } from './icons'

type ServerType = ServerConfig['type']

const blankServer = (): ServerConfig => ({
  id: '', name: '', host: '', sshPort: 22, sshUser: 'root', sshPassword: '',
  type: 'csqtt', tunnelPort: 46000, webPort: 46002, webUser: '', webPassword: '',
  dns: '1.1.1.1', arch: 'amd64'
})

const blankClient = (): SrtpClient => ({
  id: '', label: '', address: '', public_key: '', created_at: 0, config: ''
})

const fmtTraffic = (n: number): string =>
  n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} ГБ`
    : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} МБ`
      : `${Math.round(n / 1024)} КБ`

function ServerView({ notify }: { notify: (t: string, d?: string, k?: Toast['kind']) => void }) {
  const [servers, setServers] = useState<ServerConfig[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<ServerConfig | null>(null)
  const [clientEdit, setClientEdit] = useState<SrtpClient | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelLogin, setPanelLogin] = useState('')
  const [panelPassword, setPanelPassword] = useState('')
  const [showPanelPass, setShowPanelPass] = useState(false)
  const [clientKind, setClientKind] = useState<'srtp' | 'csqtt'>('srtp')
  const [clients, setClients] = useState<SrtpClient[]>([])
  const [live, setLive] = useState<{ installed: boolean; clients: number; error?: string } | null>(null)
  const [ports, setPorts] = useState<{ srtp: number; csqtt: number; srtpState?: string; csqttState?: string; srtpInstalled?: boolean; csqttInstalled?: boolean } | null>(null)
  const [tab, setTab] = useState<'status' | 'clients' | 'deploy'>('status')
  const [busy, setBusy] = useState(false)
  const [deployLog, setDeployLog] = useState<string[]>([])
  const consoleRef = useRef<HTMLDivElement | null>(null)

  // Live install console: the engine streams every deploy output line.
  useEffect(() => api.onEvent('log', payload => {
    const l = payload as { tag?: string; message?: string }
    if (l.tag === 'deploy') setDeployLog(prev => [...prev.slice(-400), l.message ?? ''])
  }), [])
  useEffect(() => {
    if (consoleRef.current) consoleRef.current.scrollTop = consoleRef.current.scrollHeight
  }, [deployLog])

  const refresh = async () => {
    try {
      const list = await api.listServers()
      setServers(list)
      if (!selected && list.length) setSelected(list[0].id)
    } catch (e) { notify('Не удалось загрузить серверы', String(e), 'err') }
  }
  useEffect(() => { refresh() }, [])

  const current = servers.find(s => s.id === selected)

  // Keep the VPN port consistent with the server type: CSQTT → 46000,
  // SRTP/existing → 57000 (only when the field still holds the other default).
  const withTypePort = (s: ServerConfig, type: ServerType): ServerConfig => {
    let tunnelPort = s.tunnelPort
    if ((type === 'srtp' || type === 'existing') && (tunnelPort === undefined || tunnelPort === 46000)) tunnelPort = 57000
    if (type === 'csqtt' && (tunnelPort === undefined || tunnelPort === 57000)) tunnelPort = 46000
    return { ...s, type, tunnelPort }
  }

  const admin = (action: 'list' | 'create' | 'delete' | 'tune' | 'deploy' | 'detect' | 'panel' | 'info' | 'panel.clients' | 'restart', extra: Record<string, unknown> = {}) => {
    if (!current) throw new Error('Сервер не выбран')
    return api.srtpAdmin({
      action, host: current.host, port: current.sshPort,
      user: current.sshUser || 'root', password: current.sshPassword ?? '', ...extra
    })
  }

  const [reloadKey, setReloadKey] = useState(0)

  const currentRef = useRef<ServerConfig | undefined>(undefined)
  const adoptedRef = useRef<Set<string>>(new Set())
  useEffect(() => { currentRef.current = current }, [current])

  // One SSH round-trip per server selection (not per tab switch): clients,
  // ports and service states together. Deps exclude the `servers` array
  // identity (it changes on every refresh) so this does not loop SSH calls
  // and churn re-renders while the user types in the edit modal.
  useEffect(() => {
    const cur = currentRef.current
    if (!cur) { setLive(null); setPorts(null); setClients([]); return }
    let cancelled = false
    setLive(null)
    setPorts(null)
    api.srtpAdmin({
      action: 'info', host: cur.host, port: cur.sshPort,
      user: cur.sshUser || 'root', password: cur.sshPassword ?? ''
    })
      .then(r => {
        if (cancelled) return
        setLive({ installed: !!r.srtp_installed, clients: (r.clients ?? []).length })
        setPorts({
          srtp: r.srtp_port ?? 0, csqtt: r.csqtt_port ?? 0,
          srtpState: r.srtp_state, csqttState: r.csqtt_state,
          srtpInstalled: !!r.srtp_installed, csqttInstalled: !!r.csqtt_installed
        })
        setClients(r.clients ?? [])
        // Adopt credentials the server itself reports, so the CSQTT panel
        // opens without typing them (once per server).
        if (!adoptedRef.current.has(cur.id) && ((r.web_user && !cur.webUser) || (r.web_password && !cur.webPassword) || (r.web_port && !cur.webPort))) {
          api.saveServer({
            ...cur,
            webUser: cur.webUser || r.web_user,
            webPassword: cur.webPassword || r.web_password,
            webPort: cur.webPort || r.web_port
          }).then(() => { adoptedRef.current.add(cur.id); refresh() }).catch(() => {})
        }
      })
      .catch(e => { if (!cancelled) setLive({ installed: false, clients: 0, error: String(e) }) })
    return () => { cancelled = true }
  }, [selected, current?.id, reloadKey])

  const restartService = async (kind: 'srtp' | 'csqtt') => {
    if (!current) return
    const name = kind === 'srtp' ? 'SRTP' : 'CSQTT'
    if (!confirm(`Перезапустить ${name} на сервере ${current.host}? Подключённые клиенты будут отключены на время перезапуска.`)) return
    setBusy(true)
    try {
      const r = await admin('restart', { kind })
      if (r.ok === false) throw new Error(r.message || 'сервис не установлен на сервере')
      notify(`${name} перезапущен`, r.state ? `Состояние сервиса: ${r.state}` : current.host, 'ok')
      setReloadKey(k => k + 1)
    } catch (e) { notify(`Не удалось перезапустить ${name}`, String(e), 'err') }
    finally { setBusy(false) }
  }

  const tuneServer = async () => {
    if (!current) return
    setBusy(true)
    try {
      const r = await admin('tune')
      notify('Тюнинг SRTP применён', r.message, 'ok')
    } catch (e) { notify('Ошибка тюнинга', String(e), 'err') }
    finally { setBusy(false) }
  }

  const saveServer = async () => {
    if (!editing) return
    if (!editing.host || !editing.name) { notify('Укажите имя и хост', undefined, 'err'); return }
    try {
      await api.saveServer(editing); setEditing(null); await refresh(); notify('Сервер сохранён', editing.name, 'ok')
    } catch (e) { notify('Не удалось сохранить сервер', String(e), 'err') }
  }

  const deploy = async (reinstall = false) => {
    if (!current) return
    let target = current
    // CSQTT needs panel credentials at install time; fill and persist defaults.
    if (current.type === 'csqtt' && (!current.webUser || !current.webPassword)) {
      target = {
        ...current,
        webUser: current.webUser || 'admin',
        webPassword: current.webPassword || Math.random().toString(36).slice(2, 14)
      }
      await api.saveServer(target)
    }
    setBusy(true)
    setDeployLog([])
    try {
      await api.deployServer(target.id, reinstall)
      notify(reinstall ? 'Сервер переустановлен' : 'Сервер развёрнут', target.name, 'ok')
      await refresh()
      if (target.type === 'csqtt') {
        // Show the panel address and credentials right away.
        setPanelLogin(target.webUser ?? '')
        setPanelPassword(target.webPassword ?? '')
        setPanelOpen(true)
      } else {
        // The installer writes the unit without our flags and does not touch
        // the OS, so apply the tuning automatically right after install.
        try {
          await admin('tune')
          notify('Тюнинг SRTP применён', 'Буферы, флаги сервиса и ротация лога.', 'ok')
        } catch (e) { notify('Тюнинг не применился', String(e), 'err') }
      }
    } catch (e) { notify('Ошибка развёртывания', String(e), 'err') }
    finally { setBusy(false) }
  }

  const saveClient = async () => {
    if (!clientEdit || !current) return
    try {
      const res = await admin('create', { label: clientEdit.label })
      setClients(res.clients ?? [])
      setClientEdit(null)
      notify('Клиент создан', clientEdit.label, 'ok')
    } catch (e) { notify('Не удалось создать клиента', String(e), 'err') }
  }

  const delClient = async (c: SrtpClient) => {
    if (!current || !confirm(`Удалить клиента «${c.label}»? Он будет удалён и на сервере — устройство потеряет доступ.`)) return
    try {
      const res = await admin('delete', { clientId: c.id })
      setClients(res.clients ?? [])
      notify('Клиент удалён', c.label, 'ok')
    } catch (e) { notify('Не удалось удалить клиента', String(e), 'err') }
  }

  const copyClientConfig = async (c: SrtpClient) => {
    await navigator.clipboard.writeText(c.config)
    notify('WG-конфиг скопирован', c.label, 'ok')
  }

  const copyLink = async (c: SrtpClient) => {
    if (!current) return
    // SRTP clients belong to the SRTP listener: ask the server for its real
    // port and never fall back to a saved value that may belong to CSQTT.
    let port = 57000
    try {
      const detected = await admin('detect')
      if (detected.srtp_port && detected.srtp_port > 0) port = detected.srtp_port
    } catch { /* keep 57000 */ }
    const json = {
      name: c.label, mode: 'srtp', turn: 'dion:auto', useDION: true,
      peer: `${current.host}:${port}`,
      listen: '127.0.0.1:9000', n: 30, udp: true, wg: c.config
    }
    const bytes = new TextEncoder().encode(JSON.stringify(json))
    let bin = ''
    for (const b of bytes) bin += String.fromCharCode(b)
    await navigator.clipboard.writeText('vbridge://' + btoa(bin))
    notify('Ссылка vbridge:// скопирована', `${c.label} · ${current.host}:${port}`, 'ok')
  }

  const importSrtpClient = async (c: SrtpClient) => {
    try {
      // Reuse the copy path's link construction by writing it to the clipboard
      // is not enough: build and import directly.
      let port = current?.tunnelPort || 57000
      try { const d = await admin('detect'); if (d.srtp_port) port = d.srtp_port } catch { /* ignore */ }
      const json = { name: c.label, mode: 'srtp', turn: 'dion:auto', useDION: true, peer: `${current?.host}:${port}`, listen: '127.0.0.1:9000', n: 30, udp: true, wg: c.config }
      const bytes = new TextEncoder().encode(JSON.stringify(json))
      let bin = ''
      for (const b of bytes) bin += String.fromCharCode(b)
      await api.importLink('vbridge://' + btoa(bin))
      notify('Профиль добавлен', c.label, 'ok')
    } catch (e) { notify('Не удалось импортировать', String(e), 'err') }
  }

  const [panelAccounts, setPanelAccounts] = useState<{ name: string; ip: string; link: string; up: number; down: number; active: boolean }[]>([])
  const loadPanelAccounts = async () => {
    if (!current) return
    setBusy(true)
    try {
      const r = await admin('panel.clients')
      setPanelAccounts(r.accounts ?? [])
      notify('Профили панели загружены', `${(r.accounts ?? []).length} шт.`, 'ok')
    } catch (e) { notify('Не удалось получить профили панели', String(e), 'err') }
    finally { setBusy(false) }
  }
  const importPanelAccount = async (a: { name: string; link: string }) => {
    try {
      await api.importLink(a.link)
      notify('Профиль добавлен', a.name, 'ok')
    } catch (e) { notify('Не удалось импортировать', String(e), 'err') }
  }

  const openPanel = () => {
    if (!current) return
    setPanelLogin(current.webUser ?? '')
    setPanelPassword(current.webPassword ?? '')
    setPanelOpen(true)
  }

  const savePanel = async () => {
    if (!current) return
    try {
      // Apply on the server too (the panel reads csqtt.env), not just locally.
      if (current.type === 'csqtt' || current.type === 'existing') {
        try {
          await admin('panel', { webUser: panelLogin, webPassword: panelPassword })
        } catch (e) {
          if (!panelLogin || !panelPassword) throw e
          notify('Панель на сервере не обновлена', String(e), 'err')
        }
      }
      await api.saveServer({ ...current, webUser: panelLogin, webPassword: panelPassword })
      await refresh()
      setPanelOpen(false)
      notify('Доступ к панели сохранён', undefined, 'ok')
    } catch (e) { notify('Не удалось сохранить', String(e), 'err') }
  }

  const copyText = async (text: string, what: string) => {
    await navigator.clipboard.writeText(text)
    notify(`${what} скопирован`, undefined, 'ok')
  }

  // --- Multilink (Happ-style subscription) -----------------------------------
  interface Candidate { entryId: string; name: string; provider: 'srtp' | 'csqtt'; peer: string; link: string; serverName: string }
  const [multiOpen, setMultiOpen] = useState(false)
  const [ownerSubs, setOwnerSubs] = useState<OwnerSubscription[]>([])
  const [remoteSubs, setRemoteSubs] = useState<OwnerSubscription[]>([])
  const [remoteLoading, setRemoteLoading] = useState(false)
  const [multiName, setMultiName] = useState('')
  const [multiHostId, setMultiHostId] = useState('')
  const [multiToken, setMultiToken] = useState('')
  const [multiEditId, setMultiEditId] = useState<string | null>(null)
  const [multiExpiresDays, setMultiExpiresDays] = useState(0)
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [multiBusy, setMultiBusy] = useState(false)
  const [multiLoading, setMultiLoading] = useState(false)

  const genToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)))
    .map(b => b.toString(16).padStart(2, '0')).join('')

  const loadOwnerSubs = async () => {
    try { setOwnerSubs(await api.listOwnerSubscriptions()) } catch { /* ignore */ }
  }

  // Load multilinks stored on the configured servers (central subscription
  // store), so a fresh PC that only has the server added shows them all.
  const loadRemoteSubs = async () => {
    if (!servers.length) return
    setRemoteLoading(true)
    const out: OwnerSubscription[] = []
    for (const srv of servers) {
      try {
        const r = await api.srtpAdmin({
          action: 'sub.list', host: srv.host, port: srv.sshPort,
          user: srv.sshUser || 'root', password: srv.sshPassword ?? ''
        })
        for (const s of (r.subscriptions ?? [])) {
          const remainingDays = s.expiresAt ? Math.ceil((s.expiresAt - Date.now()) / 86400000) : 0
          out.push({
            id: `remote:${srv.id}:${s.token}`,
            name: s.name || 'Без названия',
            token: s.token, hostServerId: srv.id, host: srv.host,
            url: `http://${srv.host}:18080/sub/${s.token}`,
            entryIds: s.entryIds ?? [],
            updatedAt: s.updatedAt || 0,
            expiresAt: s.expiresAt,
            expiresDays: remainingDays <= 0 ? undefined : remainingDays <= 31 ? 30 : remainingDays <= 91 ? 90 : 365
          })
        }
      } catch { /* server unreachable or no store yet: skip it */ }
    }
    setRemoteSubs(out)
    setRemoteLoading(false)
  }

  // Local records win over their remote twins (same host + token shown once).
  const mergedSubs: OwnerSubscription[] = [
    ...ownerSubs,
    ...remoteSubs.filter(r => !ownerSubs.some(o => o.hostServerId === r.hostServerId && o.token === r.token))
  ]

  const resetMulti = () => {
    setMultiEditId(null); setMultiName(''); setMultiToken(genToken()); setMultiExpiresDays(0)
    setCandidates([]); setChecked(new Set())
    setMultiHostId(current?.id ?? servers[0]?.id ?? '')
  }

  const openMulti = async () => {
    setMultiOpen(true)
    resetMulti()
    await loadOwnerSubs()
    loadRemoteSubs()
  }

  const buildSrtpLink = (c: SrtpClient, host: string, port: number) => {
    const json = {
      name: c.label, mode: 'srtp', turn: 'dion:auto', useDION: true,
      peer: `${host}:${port}`, listen: '127.0.0.1:9000', n: 30, udp: true, wg: c.config
    }
    const bytes = new TextEncoder().encode(JSON.stringify(json))
    let bin = ''
    for (const b of bytes) bin += String.fromCharCode(b)
    return 'vbridge://' + btoa(bin)
  }

  const loadCandidates = async (preselect?: string[]) => {
    setMultiLoading(true)
    const out: Candidate[] = []
    for (const srv of servers) {
      const base = { host: srv.host, port: srv.sshPort, user: srv.sshUser || 'root', password: srv.sshPassword ?? '' }
      let srtpPort = 0
      let csqttPort = 0
      try {
        const info = await api.srtpAdmin({ ...base, action: 'info' })
        srtpPort = info.srtp_port ?? 0
        csqttPort = info.csqtt_port ?? 0
        for (const c of (info.clients ?? [])) {
          const port = srtpPort || (srv.type !== 'csqtt' && srv.tunnelPort ? srv.tunnelPort : 57000)
          out.push({
            entryId: `srtp:${c.public_key}`,
            name: `${srv.name} — ${c.label}`, provider: 'srtp' as const,
            peer: `${srv.host}:${port}`, link: buildSrtpLink(c, srv.host, port), serverName: srv.name
          })
        }
      } catch { /* server unreachable: skip it */ }
      try {
        const r = await api.srtpAdmin({ ...base, action: 'panel.clients', webUser: srv.webUser, webPassword: srv.webPassword })
        for (const a of (r.accounts ?? [])) {
          const port = csqttPort || (srv.type === 'csqtt' && srv.tunnelPort ? srv.tunnelPort : 46000)
          out.push({
            entryId: `csqtt:${a.ip || a.name}:${a.name}`,
            name: `${srv.name} — ${a.name || a.ip}`, provider: 'csqtt' as const,
            peer: `${srv.host}:${port}`, link: a.link, serverName: srv.name
          })
        }
      } catch { /* no CSQTT panel on this server: skip */ }
    }
    setCandidates(out)
    setChecked(new Set(preselect ?? []))
    setMultiLoading(false)
    if (!out.length) notify('Клиенты не найдены', 'Проверьте, что серверы доступны по SSH и на них есть клиенты SRTP/CSQTT.', 'err')
  }

  const generateMulti = async () => {
    const entries: SubscriptionEntry[] = candidates
      .filter(c => checked.has(c.entryId))
      .map(c => ({
        id: c.entryId, name: c.name, provider: c.provider, peer: c.peer, link: c.link,
        // Explicit DION bootstrap for every entry — crucial for CSQTT, whose
        // raw csqtt:// link itself carries no turn marker.
        turn: 'dion:auto', useDION: true
      }))
    if (!entries.length) { notify('Ничего не выбрано', 'Отметьте хотя бы одного клиента.', 'err'); return }
    if (!multiName.trim()) { notify('Укажите название мультиссылки', undefined, 'err'); return }
    const existing = multiEditId ? ownerSubs.find(o => o.id === multiEditId) : undefined
    const hostId = existing?.hostServerId ?? multiHostId
    const token = existing?.token ?? multiToken
    if (!hostId) { notify('Нет сервера для публикации', 'Добавьте сервер во вкладке «Сервер».', 'err'); return }
    setMultiBusy(true)
    try {
      const expiresAt = multiExpiresDays > 0 ? Date.now() + multiExpiresDays * 86400000 : undefined
      const payload = JSON.stringify({ version: 1, name: multiName.trim(), updatedAt: Date.now(), ...(expiresAt ? { expiresAt } : {}), servers: entries })
      const pub = await api.publishSubscription(hostId, token, 18080, payload)
      const record: OwnerSubscription = {
        id: existing?.id ?? `sub_${Date.now().toString(36)}`,
        name: multiName.trim(), token, hostServerId: hostId,
        host: servers.find(s => s.id === hostId)?.host ?? existing?.host ?? '',
        url: pub.url, entryIds: entries.map(e => e.id), updatedAt: Date.now(),
        expiresAt, expiresDays: multiExpiresDays || undefined
      }
      await api.saveOwnerSubscription(record)
      await navigator.clipboard.writeText(pub.url)
      setMultiEditId(record.id)
      await loadOwnerSubs()
      loadRemoteSubs()
      notify(existing ? 'Мультиссылка обновлена' : 'Мультиссылка сгенерирована',
        `${pub.url} · ${entries.length} серверов (ссылка скопирована)`, 'ok')
    } catch (e) { notify('Не удалось опубликовать мультиссылку', String(e), 'err') }
    finally { setMultiBusy(false) }
  }

  const editMulti = (o: OwnerSubscription) => {
    setMultiEditId(o.id); setMultiName(o.name); setMultiToken(o.token); setMultiHostId(o.hostServerId)
    setMultiExpiresDays(o.expiresDays || 0)
    setCandidates([]); setChecked(new Set(o.entryIds))
    loadCandidates(o.entryIds)
  }

  const deleteMulti = async (o: OwnerSubscription) => {
    if (!confirm(`Удалить мультиссылку «${o.name}»? Файл подписки на сервере будет удалён, а у пользователей профили этой мультиссылки исчезнут при обновлении.`)) return
    try { await api.unpublishSubscription(o.hostServerId, o.token) } catch { /* file may already be gone */ }
    await api.deleteOwnerSubscription(o.id)
    if (multiEditId === o.id) resetMulti()
    await loadOwnerSubs()
    loadRemoteSubs()
    notify('Мультиссылка удалена', o.name, 'ok')
  }

  const cfield = (key: keyof ServerConfig, label: string, mono = false, type = 'text') => (
    <div className="field" key={key}>
      <label>{label}</label>
      <input className={'input' + (mono ? ' mono' : '')} type={type} value={String(editing?.[key] ?? '')}
        onChange={e => setEditing(prev => prev
          ? { ...prev, [key]: type === 'number' ? Number(e.target.value) || 0 : e.target.value }
          : prev)} />
    </div>
  )

  return (
    <>
      <div className="section-head">
        <div><h1 className="view-title">Сервер</h1><div className="view-desc">Развёртывание и управление клиентами на вашем VPS</div></div>
        <div className="flex">
          <button className="btn btn-sm" onClick={refresh}><IconRefresh size={15} />Обновить</button>
          <button className="btn btn-sm" onClick={openMulti} title="Единая ссылка на несколько серверов для пользователей"><IconBolt size={15} />Мультиссылка</button>
          <button className="btn btn-primary" onClick={() => setEditing(blankServer())}><IconPlus size={16} />Добавить сервер</button>
        </div>
      </div>

      <div className="grid-2" style={{ gridTemplateColumns: '300px minmax(0, 1fr)' }}>
        <section className="card card-pad">
          <div className="card-title">Серверы</div>
          <p className="card-sub">Настройки подключения по SSH</p>
          <div className="list">
            {servers.map(s => (
              <div key={s.id} className={'list-item' + (selected === s.id ? ' selected' : '')}
                onClick={() => setSelected(s.id)} style={{ cursor: 'pointer' }}>
                <div className="item-icon"><IconServer size={17} /></div>
                <div className="item-main">
                  <div className="item-name">{s.name}</div>
                  <div className="item-meta">{s.host}:{s.sshPort}</div>
                </div>
              </div>
            ))}
            {servers.length === 0 && <div className="hint">Нет добавленных серверов.</div>}
          </div>
        </section>

        <section className="card card-pad">
          {!current ? (
            <div className="empty"><IconServer size={36} />
              <div className="empty-title">Выберите сервер</div>
              <div className="empty-desc">Добавьте VPS с CSQTT или SRTP, чтобы управлять клиентами и развёртыванием.</div>
            </div>
          ) : (
            <>
              <div className="section-head">
                <div>
                  <div className="card-title">{current.name}</div>
                  <div className="hint mono">{current.host}:{current.sshPort} · {current.type}</div>
                </div>
                <div className="flex">
                  <button className="icon-btn" onClick={() => setEditing({ ...current })} title="Изменить">✎</button>
                  <button className="icon-btn danger" onClick={async () => {
                    if (!confirm('Удалить сервер из списка?')) return
                    await api.deleteServer(current.id); setSelected(null); await refresh()
                  }} title="Удалить"><IconTrash size={15} /></button>
                </div>
              </div>
              <div className="tabs">
                {([['status', 'Состояние'], ['clients', 'Клиенты'], ['deploy', 'Развёртывание']] as const).map(([id, label]) =>
                  <button key={id} className={'tab' + (tab === id ? ' active' : '')} onClick={() => setTab(id)}>{label}</button>)}
              </div>

              {tab === 'status' && (
                <>
                  <div className="flex" style={{ justifyContent: 'flex-end', marginBottom: 10 }}>
                    <button className="btn btn-sm" onClick={() => setReloadKey(k => k + 1)}>
                      <IconRefresh size={14} />Обновить с сервера</button>
                  </div>
                  <div className="stat-grid">
                    <div className="stat"><div className="stat-label">SRTP</div>
                      <div className={'stat-value ' + (ports?.srtpInstalled ? 'text-green' : 'text-red')}>
                        {ports == null ? '…' : ports.srtpInstalled ? 'установлен' : 'не установлен'}</div>
                      <div className="stat-foot">
                        {ports?.srtp ? `UDP ${ports.srtp}` : 'порт не найден'}{ports?.srtpState ? ` · ${ports.srtpState}` : ''}
                      </div>
                      <button className="btn btn-sm" style={{ marginTop: 8 }} disabled={busy || !ports?.srtpInstalled}
                        onClick={() => restartService('srtp')} title="Перезапустить сервис vbridge-srtp на сервере (systemctl restart)">
                        Перезапустить
                      </button></div>
                    <div className="stat"><div className="stat-label">CSQTT</div>
                      <div className={'stat-value ' + (ports?.csqttInstalled ? 'text-green' : 'text-muted')}>
                        {ports == null ? '…' : ports.csqttInstalled ? 'установлен' : 'не установлен'}</div>
                      <div className="stat-foot">
                        {ports?.csqtt ? `UDP ${ports.csqtt}` : 'порт не найден'}{ports?.csqttState ? ` · ${ports.csqttState}` : ''}
                      </div>
                      <button className="btn btn-sm" style={{ marginTop: 8 }} disabled={busy || !ports?.csqttInstalled}
                        onClick={() => restartService('csqtt')} title="Перезапустить сервис vbridge-csqtt на сервере (systemctl restart)">
                        Перезапустить
                      </button></div>
                    <div className="stat"><div className="stat-label">Клиентов SRTP</div>
                      <div className="stat-value accent">{live?.installed ? live.clients : '—'}</div></div>
                    <div className="stat"><div className="stat-label">Адрес</div>
                      <div className="stat-value" style={{ fontSize: 13 }}>{current.host}</div></div>
                  </div>
                  {live && !live.installed && (
                    <div className="hint text-red" style={{ marginTop: 10 }}>{live.error}</div>
                  )}
                  {live?.installed && ports && !ports.srtp && (
                    <div className="hint text-red" style={{ marginTop: 10 }}>
                      SRTP установлен, но сервис не слушает порт (состояние: {ports.srtpState || 'неизвестно'}).
                      Проверьте на сервере: <span className="mono">systemctl status vbridge-srtp</span>
                    </div>
                  )}
                </>
              )}

              {tab === 'clients' && (
                <>
                  <div className="tabs" style={{ marginBottom: 14 }}>
                    <button className={'tab' + (clientKind === 'srtp' ? ' active' : '')} onClick={() => setClientKind('srtp')}>Клиенты SRTP</button>
                    <button className={'tab' + (clientKind === 'csqtt' ? ' active' : '')} onClick={() => setClientKind('csqtt')}>Клиенты CSQTT</button>
                  </div>

                  {clientKind === 'srtp' ? (
                    <>
                      <div className="flex" style={{ marginBottom: 12 }}>
                        <span className="hint">Устройства SRTP: у каждого свой ключ и IP</span><div className="spacer" />
                        <button className="btn btn-sm" onClick={() => setReloadKey(k => k + 1)}><IconRefresh size={14} /></button>
                        <button className="btn btn-sm" onClick={() => setClientEdit(blankClient())}>
                          <IconPlus size={15} />Создать клиента</button>
                      </div>
                      <div className="list">
                        {clients.map(c => (
                          <div className="list-item" key={c.id}>
                            <div className="item-icon" style={{ color: 'var(--green)' }}>●</div>
                            <div className="item-main">
                              <div className="item-name">{c.label}</div>
                              <div className="item-meta">{c.address} · {c.public_key.slice(0, 16)}…</div>
                            </div>
                            <button className="btn btn-sm" onClick={() => copyLink(c)} title="Скопировать ссылку vbridge://">Ссылка</button>
                            <button className="btn btn-sm" onClick={() => importSrtpClient(c)} title="Добавить профиль в LetsTune">Импорт</button>
                            <button className="icon-btn" title="Скопировать WG-конфиг" onClick={() => copyClientConfig(c)}><IconCopy /></button>
                            <button className="icon-btn danger" onClick={() => delClient(c)}><IconTrash /></button>
                          </div>
                        ))}
                        {clients.length === 0 && <div className="hint">Клиентов нет.</div>}
                      </div>
                      <div className="hint" style={{ marginTop: 10 }}>
                        Чтобы подключить устройство: «Ссылка» → импорт в приложении на этом устройстве.
                        Конфиг копируйте, только если импорт ссылки недоступен.
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="hint" style={{ marginBottom: 12, lineHeight: 1.7 }}>
                        Клиенты CSQTT управляются в веб-панели самого сервера. Открой её здесь (вход по логину и паролю) и создавай/удаляй клиентов там.
                      </div>
                      {(() => {
                        const url = `https://${current.host}:${current.webPort || 46002}`
                        return (
                          <>
                            <div className="field"><label>Адрес панели CSQTT</label>
                              <div className="flex">
                                <input className="input mono" readOnly value={url} />
                                <button className="btn btn-sm" onClick={() => api.openPanel(url)}>Открыть панель</button>
                                <button className="btn btn-sm" onClick={() => copyText(url, 'Адрес')}>Копировать</button>
                              </div>
                            </div>
                            <div className="row">
                              <div className="field"><label>Логин панели</label>
                                <input className="input mono" readOnly value={current.webUser || '—'} /></div>
                              <div className="field"><label>Пароль панели</label>
                                <div className="flex">
                                  <input className="input mono" readOnly type={showPanelPass ? 'text' : 'password'} value={current.webPassword || '—'} />
                                  <button className="icon-btn" title={showPanelPass ? 'Скрыть' : 'Показать'}
                                    onClick={() => setShowPanelPass(v => !v)}>
                                    {showPanelPass ? <IconEyeOff /> : <IconEye />}
                                  </button>
                                </div>
                              </div>
                            </div>
                            <button className="btn btn-sm" onClick={openPanel}>Изменить доступ к панели</button>
                            <div className="divider" />
                            <div className="flex" style={{ marginBottom: 10 }}>
                              <span className="hint">Профили из панели CSQTT</span>
                              <div className="spacer" />
                              <button className="btn btn-sm" disabled={busy} onClick={loadPanelAccounts}>
                                <IconRefresh size={14} />Загрузить из панели
                              </button>
                            </div>
                            <div className="list">
                              {panelAccounts.map(a => (
                                <div className="list-item" key={a.link || a.name}>
                                  <div className="item-icon" style={{ color: a.active ? 'var(--green)' : 'var(--muted-2)' }}>●</div>
                                  <div className="item-main">
                                    <div className="item-name">{a.name || a.ip}</div>
                                    <div className="item-meta">{a.ip} · ↑{fmtTraffic(a.up)} ↓{fmtTraffic(a.down)}</div>
                                  </div>
                                  <button className="btn btn-sm" onClick={() => copyText(a.link, 'Ссылка')}>Ссылка</button>
                                  <button className="btn btn-sm" onClick={() => importPanelAccount(a)}>Импорт</button>
                                </div>
                              ))}
                              {panelAccounts.length === 0 && <div className="hint">Нажмите «Загрузить из панели».</div>}
                            </div>
                          </>
                        )
                      })()}
                    </>
                  )}
                </>
              )}

              {tab === 'deploy' && (
                <>
                  <div className="field">
                    <label>Тип сервера</label>
                    <select className="select" value={current.type}
                      onChange={async e => {
                        const type = e.target.value as ServerType
                        const next = withTypePort(current, type)
                        await api.saveServer(next); await refresh()
                      }}>
                      <option value="csqtt">CSQTT 2.5</option>
                      <option value="srtp">SRTP</option>
                      <option value="existing">Уже установлен (ничего не ставить)</option>
                    </select>
                  </div>
                  <p className="card-sub">
                    Развёртывание по SSH. Порты туннеля и веб-панели должны отличаться от SSH.
                    Перед установкой сохраняется резервная копия базы и ключей.
                  </p>
                  <div className="flex">
                    {current.type !== 'existing' ? (
                      <>
                        <button className="btn btn-primary" disabled={busy} onClick={() => deploy(false)}>
                          {busy ? 'Работает…' : 'Развернуть / обновить с сохранением'}</button>
                        <button className="btn btn-danger" disabled={busy} onClick={() => deploy(true)}>Переустановить</button>
                      </>
                    ) : (
                      <div className="hint">
                        Для этого сервера установка отключена — используется то, что уже стоит на нём.
                        Ниже можно применить тюнинг и управлять клиентами.
                      </div>
                    )}
                  </div>
                  <div className="divider" />
                  <div className="card-title">Тюнинг SRTP</div>
                  <p className="card-sub">
                    UDP-буферы ядра, флаги сервиса (uplink-reseq, downlink-small-conns, keepalive) и ротация лога.
                    Применять после каждой переустановки SRTP.
                  </p>
                  <button className="btn" disabled={busy} onClick={tuneServer}>Применить тюнинг SRTP</button>
                  <div className="deploy-console mono" ref={consoleRef}>
                    {deployLog.length === 0
                      ? <span className="hint">Консоль установки: здесь появится вывод процесса на сервере.</span>
                      : deployLog.map((line, i) => <div key={i}>{line}</div>)}
                  </div>
                </>
              )}
            </>
          )}
        </section>
      </div>

      {editing && (
        <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setEditing(null) }}>
          <div className="modal">
            <div className="modal-head"><div className="modal-title">{editing.id ? 'Изменить сервер' : 'Новый сервер'}</div>
              <button className="icon-btn" onClick={() => setEditing(null)}><IconClose /></button></div>
            <div className="row">{cfield('name', 'Название')}{cfield('host', 'Хост / IP', true)}</div>
            <div className="row">{cfield('sshUser', 'SSH пользователь')}{cfield('sshPort', 'SSH порт', true, 'number')}</div>
            {cfield('sshPassword', 'SSH пароль', false, 'password')}
            <div className="field"><label>Тип</label>
              <select className="select" value={editing.type}
                onChange={e => setEditing(withTypePort(editing, e.target.value as ServerType))}>
                <option value="csqtt">CSQTT 2.5</option><option value="srtp">SRTP</option>
                <option value="existing">Уже установлен (ничего не ставить)</option>
              </select></div>
            <div className="row">{cfield('tunnelPort', 'Порт туннеля', true, 'number')}
              {editing.type === 'csqtt' && cfield('webPort', 'Порт веб-панели', true, 'number')}</div>
            {editing.type === 'csqtt' && (
              <div className="hint" style={{ marginBottom: 12 }}>
                Логин и пароль веб-панели можно ввести позже — кнопкой «Панель» у добавленного сервера.
              </div>
            )}
            <div className="row">{cfield('dns', 'IPv4 DNS', true)}{cfield('arch', 'Архитектура', true)}</div>
            <div className="modal-foot"><button className="btn" onClick={() => setEditing(null)}>Отмена</button>
              <button className="btn btn-primary" onClick={saveServer}>Сохранить</button></div>
          </div>
        </div>
      )}

      {clientEdit && (
        <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setClientEdit(null) }}>
          <div className="modal">
            <div className="modal-head"><div className="modal-title">Новый клиент</div>
              <button className="icon-btn" onClick={() => setClientEdit(null)}><IconClose /></button></div>
            <p className="card-sub">Сервер выдаст клиенту свой ключ WireGuard и свободный IP.</p>
            <div className="field"><label>Имя устройства</label>
              <input className="input" placeholder="Phone" value={clientEdit.label}
                onChange={e => setClientEdit({ ...clientEdit, label: e.target.value })} /></div>
            <div className="modal-foot"><button className="btn" onClick={() => setClientEdit(null)}>Отмена</button>
              <button className="btn btn-primary" onClick={saveClient} disabled={!clientEdit.label.trim()}>Создать</button></div>
          </div>
        </div>
      )}
      {panelOpen && current && (
        <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setPanelOpen(false) }}>
          <div className="modal">
            <div className="modal-head"><div className="modal-title">Веб-панель CSQTT</div>
              <button className="icon-btn" onClick={() => setPanelOpen(false)}><IconClose /></button></div>
            <p className="card-sub">Админка CSQTT-сервера. Для SRTP панели нет — там управление по SSH.</p>
            {(() => {
              const url = `https://${current.host}:${current.webPort || 46002}`
              return (
                <>
                  <div className="field"><label>Адрес панели</label>
                    <div className="flex">
                      <input className="input mono" readOnly value={url} />
                      <button className="btn btn-sm" onClick={() => api.openExternal(url)}>Открыть</button>
                      <button className="btn btn-sm" onClick={() => copyText(url, 'Адрес')}>Копировать</button>
                    </div>
                  </div>
                  <div className="hint" style={{ marginBottom: 14 }}>
                    Панель работает по HTTPS с самоподписанным сертификатом — браузер может предупредить, это нормально.
                  </div>
                </>
              )
            })()}
            <div className="field"><label>Логин</label>
              <input className="input" value={panelLogin} onChange={e => setPanelLogin(e.target.value)} />
            </div>
            <div className="field"><label>Пароль</label>
              <div className="flex">
                <input className="input" type={showPanelPass ? 'text' : 'password'} value={panelPassword}
                  onChange={e => setPanelPassword(e.target.value)} />
                <button className="icon-btn" title={showPanelPass ? 'Скрыть' : 'Показать'}
                  onClick={() => setShowPanelPass(v => !v)}>
                  {showPanelPass ? <IconEyeOff /> : <IconEye />}
                </button>
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setPanelOpen(false)}>Закрыть</button>
              <button className="btn btn-primary" onClick={savePanel}>Сохранить</button>
            </div>
          </div>
        </div>
      )}

      {multiOpen && (
        <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setMultiOpen(false) }}>
          <div className="modal" style={{ width: 'min(760px, calc(100vw - 60px))' }}>
            <div className="modal-head"><div className="modal-title">Мультиссылки</div>
              <button className="icon-btn" onClick={() => setMultiOpen(false)}><IconClose /></button></div>
            <p className="card-sub" style={{ lineHeight: 1.6 }}>
              Мультиссылка — единый URL подписки на несколько серверов. Пользователь добавляет ссылку
              один раз и получает доступный в ней список серверов. При изменении состава подписки или
              адреса сервера данные пользователя обновляются автоматически при запуске приложения
              либо по кнопке «Обновить мультиссылки». Для каждого пользователя создаётся отдельная
              ссылка с собственным токеном и набором серверов.
            </p>

            <div className="flex" style={{ marginTop: 14, marginBottom: 4 }}>
              <div className="card-title">Ваши мультиссылки</div>
              <div className="spacer" />
              <button className="btn btn-sm" disabled={remoteLoading} onClick={loadRemoteSubs} title="Подгрузить мультиссылки, хранящиеся на добавленных серверах">
                <IconRefresh size={14} />{remoteLoading ? 'Загружаю с серверов…' : 'Загрузить с серверов'}
              </button>
            </div>
            {mergedSubs.length > 0 && (
              <>
                <div className="list">
                  {mergedSubs.map(o => (
                    <div className="list-item" key={o.id}>
                      <div className="item-icon" style={{ color: 'var(--green)' }}><IconBolt size={16} /></div>
                      <div className="item-main">
                        <div className="item-name">{o.name}</div>
                        <div className="item-meta mono" style={{ wordBreak: 'break-all' }}>{o.url}</div>
                        <div className="item-meta">{o.host ? `${o.host} · ` : ''}{o.entryIds.length} серверов · обновлено {o.updatedAt ? new Date(o.updatedAt).toLocaleString('ru-RU') : '—'}{o.expiresAt ? (o.expiresAt < Date.now() ? ' · срок истёк' : ` · действует до ${new Date(o.expiresAt).toLocaleDateString('ru-RU')}`) : ''}</div>
                      </div>
                      <button className="btn btn-sm" onClick={() => copyText(o.url, 'Мультиссылка')}>Копировать</button>
                      <button className="btn btn-sm" onClick={() => editMulti(o)}>Изменить</button>
                      <button className="icon-btn danger" title="Удалить мультиссылку" onClick={() => deleteMulti(o)}><IconTrash size={15} /></button>
                    </div>
                  ))}
                </div>
                <div className="divider" />
              </>
            )}

            <div className="card-title">{multiEditId ? 'Редактировать: ' + multiName : 'Новая мультиссылка'}</div>
            <div className="row">
              <div className="field">
                <label>Имя</label>
                <input className="input" value={multiName}
                  onChange={e => setMultiName(e.target.value)} />
              </div>
              <div className="field">
                <label>Хостить файл подписки на сервере</label>
                <select className="select" value={multiHostId} disabled={!!multiEditId}
                  onChange={e => setMultiHostId(e.target.value)}>
                  {servers.length === 0 && <option value="">Нет серверов</option>}
                  {servers.map(s => <option key={s.id} value={s.id}>{s.name} ({s.host})</option>)}
                </select>
              </div>
            </div>
            <div className="field" style={{ maxWidth: 340 }}>
              <label>Срок действия ссылки (проверяется API на сервере)</label>
              <select className="select" value={multiExpiresDays} onChange={e => setMultiExpiresDays(Number(e.target.value))}>
                <option value={0}>Бессрочно</option>
                <option value={30}>30 дней</option>
                <option value={90}>90 дней</option>
                <option value={365}>1 год</option>
              </select>
            </div>
            <div className="hint" style={{ lineHeight: 1.6 }}>
              Публикуется на выбранном VPS (служба <span className="mono">letstune-sub</span>, порт 18080).
              Подписка формируется API на сервере по адресу <span className="mono">http://IP:18080/sub/токен</span> (старый формат <span className="mono">/токен.json</span> продолжает работать). Ссылка секретная: кто её знает, тот скачает ключи клиентов из этой подписки.
            </div>
            <div className="hint" style={{ lineHeight: 1.6, color: 'var(--amber)', marginTop: 8 }}>
              <b>Важно:</b> для каждого пользователя и каждого его устройства создавайте отдельный клиентский профиль
              (SRTP — отдельный ключ и IP, CSQTT — отдельный аккаунт панели). Один и тот же профиль
              нельзя выдавать нескольким пользователям: одновременное подключение с одного профиля не будет работать.
            </div>

            <div className="flex" style={{ margin: '14px 0 10px' }}>
              <button className="btn btn-sm" disabled={multiBusy || multiLoading || servers.length === 0}
                onClick={() => loadCandidates(multiEditId ? ownerSubs.find(o => o.id === multiEditId)?.entryIds ?? [] : undefined)}>
                <IconRefresh size={14} />Загрузить клиентов со всех серверов
              </button>
              {candidates.length > 0 && <span className="hint">Найдено: {candidates.length} · выбрано: {checked.size}</span>}
            </div>

            {multiLoading && <div className="hint" style={{ marginBottom: 8 }}>Загружаю клиентов с серверов…</div>}
            {candidates.length > 0 && (
              <div className="list" style={{ maxHeight: 300, overflowY: 'auto' }}>
                {candidates.map(c => (
                  <label className="list-item" key={c.entryId + '|' + c.name} style={{ cursor: 'pointer' }}>
                    <input type="checkbox" checked={checked.has(c.entryId)}
                      onChange={e => setChecked(prev => {
                        const next = new Set(prev)
                        if (e.target.checked) next.add(c.entryId); else next.delete(c.entryId)
                        return next
                      })} />
                    <div className="item-main">
                      <div className="item-name">{c.name}</div>
                      <div className="item-meta mono">{c.peer}</div>
                    </div>
                    {mergedSubs.some(o => o.id !== multiEditId && o.entryIds.includes(c.entryId)) && (
                      <span className="badge wg" title="Этот клиент уже включён в другую мультиссылку. Один профиль нельзя использовать у нескольких пользователей — создайте отдельный клиент.">уже используется</span>
                    )}
                    <span className={'badge ' + c.provider}>{c.provider}</span>
                  </label>
                ))}
              </div>
            )}

            <div className="modal-foot">
              <button className="btn" onClick={() => setMultiOpen(false)}>Закрыть</button>
              {multiEditId && <button className="btn" disabled={multiBusy || multiLoading} onClick={resetMulti}>Новая мультиссылка</button>}
              <button className="btn btn-primary" disabled={multiBusy || multiLoading || checked.size === 0 || !multiName.trim() || !multiHostId}
                onClick={generateMulti}>
                {multiBusy ? 'Публикуется…' : multiLoading ? 'Загрузка…' : multiEditId ? 'Обновить мультиссылку' : 'Сгенерировать мультиссылку'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

export default memo(ServerView)
