import { ipcMain, BrowserWindow, session, shell } from 'electron'
import { createHash } from 'crypto'
import type {
  AppSettings, AuthState, OwnerSubscription, ServerClient, ServerConfig, SplitConfig,
  StoredSubscription, SubscriptionEntry, SubscriptionPayload, VpnProfile
} from '../shared/types'
import {
  getAuth, getLogs, getOwnerSubscriptions, getProfiles, getSelectedId, getServers, getSettings, getSplit,
  getSubscriptions,
  setAuth, setLogs, setOwnerSubscriptions, setProfiles, setSelectedId, setServers, setSettings, setSplit,
  setSubscriptions
} from './store'
import { info, ok, warn, err } from './logger'
import { pingHosts } from './ping'
import { getEngine } from './engine'
import { parseLink, profileToLink } from './links'
import { checkForUpdates } from './update'
import { applyAutostart } from './autostart'

const notify = (event: string, data: unknown) => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(`event:${event}`, data)
  }
}

/** Maps the desktop profile to the ProxyConfig used by the iOS bridge. */
function toEngineConfig(p: VpnProfile, auth: AuthState, _settings: AppSettings): Record<string, unknown> {
  const provider = p.provider === 'csqtt' ? 'csqtt' : 'srtp'
  // Both CSQTT and SRTP authenticate through DION; VK is not used.
  const useDion = true
  return {
    name: p.name,
    vk_link: p.calls?.[0] ?? '',
    calls: p.calls ?? [],
    peer_addr: p.peer ?? '127.0.0.1:9000',
    listen_addr: p.listen ?? '127.0.0.1:9000',
    turn_server: p.turnHost ?? '',
    turn_port: p.turnPort ?? '',
    use_udp: true, // DION relay is UDP-only
    use_dtls: false,
    use_srtp: provider === 'srtp',
    use_wrap_a: false,
    use_csqtt: provider === 'csqtt',
    csqtt_password: p.token ?? '',
    csqtt_client_tag: p.clientId ?? '',
    num_conns: p.n ?? 20,
    wg_config: p.wg ?? '',
    device_id: p.clientId ?? '',
    wrap_a_password: p.token ?? '',
    browser_fingerprint: p.fingerprint || 'auto',
    credential_cache_mode: 'anon',
    cred_pool_cooldown_seconds: 120,
    use_dion: useDion,
    vk_cookie: provider === 'csqtt' ? (auth.vk.cookie ?? '') : '',
    dion_authorization: useDion ? (auth.dion.record ?? null) : null,
    mtu: 1280
  }
}

export function registerIpc(onTray: () => void) {
  const engineNotify = (event: string, data: unknown) => {
    if (event === 'log') {
      const m = data as { level?: string; tag?: string; message?: string }
      const msg = m.message ?? ''
      // Errors always reach the journal; deploy lines feed the install
      // console; everything else only in verbose mode (the UI stays fast).
      const verbose = getSettings().verboseLogs === true
      const isDeploy = m.tag === 'deploy'
      if (m.level !== 'err' && !isDeploy && !verbose) return
      info(m.tag ?? 'engine', msg)
      return
    }
    if (event === 'event') {
      const m = data as { type?: string; message?: string }
      err(m.type ?? 'engine', m.message ?? '')
      return
    }
    notify(event, data)
  }
  const engine = getEngine(engineNotify)

  ipcMain.handle('profiles:list', () => getProfiles())
  ipcMain.handle('profiles:selected', () => getSelectedId())
  ipcMain.handle('profiles:select', (_e, id: string) => {
    setSelectedId(id)
    notify('profiles', getProfiles())
  })
  ipcMain.handle('profiles:save', (_e, p: VpnProfile) => {
    const list = getProfiles()
    const now = Date.now()
    const item = { ...p, id: p.id || `p_${now.toString(36)}`, updatedAt: now, createdAt: p.createdAt ?? now }
    const idx = list.findIndex(x => x.id === item.id)
    if (idx >= 0) list[idx] = item; else list.push(item)
    setProfiles(list)
    if (!getSelectedId()) setSelectedId(item.id)
    notify('profiles', list)
    info('profiles', `Сохранён профиль ${item.name}`)
  })
  ipcMain.handle('profiles:delete', (_e, id: string) => {
    setProfiles(getProfiles().filter(p => p.id !== id))
    if (getSelectedId() === id) setSelectedId(getProfiles()[0]?.id ?? null)
    notify('profiles', getProfiles())
  })

  ipcMain.handle('vpn:status', () => engine.status())

  const connectProfile = async (profile: VpnProfile) => {
    if (process.platform === 'win32') {
      const { isElevated } = await import('./elevation')
      if (!(await isElevated())) {
        warn('vpn', 'Нет прав администратора для TUN-адаптера')
        throw new Error('Нужны права администратора: нажмите «Перезапустить от администратора» и подключитесь снова.')
      }
    }
    // CSQTT/SRTP use the DION session.
    if (!getAuth().dion.record) {
      throw new Error('Для подключения войдите в DION на вкладке «Авторизация».')
    }
    try {
      await engine.connect(toEngineConfig(profile, getAuth(), getSettings()))
    } catch (e) {
      const msg = String(e)
      if (msg.includes('DION: sign in')) {
        throw new Error('Сессия DION истекла или уже использована на другом устройстве. Войдите заново: «Авторизация» → «Войти повторно».')
      }
      throw e
    }
  }

  ipcMain.handle('vpn:connect', async (_e, id?: string) => {
    const profile = getProfiles().find(p => p.id === id) ??
      getProfiles().find(p => p.id === getSelectedId())
    if (!profile) throw new Error('Профиль не выбран')
    setSelectedId(profile.id)
    info('vpn', `Подключение: ${profile.name} (${profile.provider})`)
    await connectProfile(profile)
  })
  ipcMain.handle('vpn:disconnect', (event) => {
    info('vpn', `disconnect: from=${event.senderFrame?.url ?? 'main'} stack=${new Error().stack?.split('\n').slice(1, 4).join(' | ')}`)
    return engine.disconnect()
  })
  ipcMain.handle('vpn:bypass', (_e, enabled: boolean) => engine.setBypass(enabled))

  /** Builds a profile from any supported single link (no storage side effects). */
  const profileFromLink = async (link: string): Promise<VpnProfile> => {
    let p: VpnProfile
    if (link.trim().startsWith('csqtt://')) {
      const r = await engine.call('import.csqtt', { link: link.trim() }) as
        { host: string; port: number; password: string; hashes: string[]; token: string; name?: string }
      const calls = r.hashes?.length ? r.hashes : []
      p = {
        id: `p_${Date.now().toString(36)}`, name: r.name || `CSQTT ${r.host}`, provider: 'csqtt',
        peer: `${r.host}:${r.port}`, calls, token: r.password || r.token, n: 20
      }
    } else {
      p = parseLink(link)
      // A bare WG client config has no server address. If exactly one
      // SRTP-capable server is configured, use it as the peer.
      if (p.provider === 'srtp' && !p.peer) {
        const candidates = getServers().filter(s => s.host && (s.type === 'srtp' || s.type === 'existing'))
        if (candidates.length === 1) {
          const s = candidates[0]
          let port = 57000
          try {
            const d = await engine.call('srtp.admin', {
              action: 'detect', host: s.host, port: s.sshPort,
              user: s.sshUser || 'root', password: s.sshPassword ?? ''
            }) as { srtp_port?: number }
            if (d?.srtp_port) port = d.srtp_port
          } catch { /* server unreachable: keep the SRTP default */ }
          p.peer = `${s.host}:${port}`
        }
      }
    }
    return p
  }

  ipcMain.handle('import:link', async (_e, link: string) => {
    const p = await profileFromLink(link)
    const list = getProfiles()
    list.push(p)
    setProfiles(list)
    setSelectedId(p.id)
    notify('profiles', list)
    ok('import', `Импортирован профиль ${p.name}`)
    return p
  })

  // --- Multilink subscriptions (Happ-style) ---------------------------------
  const subIdForUrl = (url: string) =>
    createHash('sha256').update(url.trim()).digest('hex').slice(0, 16)

  const fetchSubscription = async (urlRaw: string): Promise<SubscriptionPayload> => {
    const url = urlRaw.trim()
    let u: URL
    try { u = new URL(url) } catch { throw new Error('Неверный URL подписки') }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error('URL подписки должен начинаться с http:// или https://')
    }
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 20000)
    let res: Response
    try {
      res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'LetsTune', Accept: 'application/json' } })
    } catch (e) {
      throw new Error(`Подписка недоступна: ${String(e)}`)
    } finally { clearTimeout(timer) }
    if (res.status === 410) throw new Error('Срок действия мультиссылки истёк: подписка отозвана по истечении срока.')
    if (!res.ok) throw new Error(`Подписка недоступна (HTTP ${res.status})`)
    let json: unknown
    try { json = JSON.parse(await res.text()) } catch { throw new Error('Подписка вернула не JSON') }
    const root = (json ?? {}) as Record<string, unknown>
    const arr = (Array.isArray(json) ? json : (root.servers ?? root.profiles ?? root.entries)) as unknown[]
    if (!Array.isArray(arr)) throw new Error('В подписке нет списка серверов')
    const servers: SubscriptionEntry[] = []
    for (const raw of arr) {
      if (!raw || typeof raw !== 'object') continue
      const r = raw as Record<string, unknown>
      const link = String(r.link ?? '')
      if (!link) continue
      const provider = String(r.provider ?? r.mode ?? '').toLowerCase() === 'csqtt' ? 'csqtt' as const : 'srtp' as const
      const id = String(r.id ?? '').trim()
        || `${provider}:${createHash('sha256').update(link).digest('hex').slice(0, 12)}`
      servers.push({
        id, name: String(r.name ?? 'Сервер'), provider,
        peer: r.peer ? String(r.peer) : undefined, link,
        turn: r.turn ? String(r.turn) : undefined,
        useDION: r.useDION === true || String(r.turn ?? '') === 'dion:auto' ? true : undefined,
        enabled: r.enabled === false ? false : undefined
      })
    }
    return {
      version: 1,
      name: typeof root.name === 'string' ? root.name : undefined,
      updatedAt: typeof root.updatedAt === 'number' ? root.updatedAt : Date.now(),
      expiresAt: typeof root.expiresAt === 'number' ? root.expiresAt : undefined,
      servers
    }
  }

  // Serialize subscription applies: a startup sync racing a manual refresh
  // (or an import) must not push the same entries twice into one list.
  let subApplyChain: Promise<unknown> = Promise.resolve()
  const withSubLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = subApplyChain.then(fn, fn)
    subApplyChain = run.then(() => undefined, () => undefined)
    return run
  }

  /** Creates/updates/removes the profiles owned by one subscription URL. */
  const applySubscriptionLocked = async (urlRaw: string) => {
    const url = urlRaw.trim()
    const data = await fetchSubscription(url)
    const subId = subIdForUrl(url)
    // Deep-copy: getProfiles() returns the store's live array, and this sync
    // awaits the engine per entry. Mutating that array directly would make
    // background edits (deletions) resurrect or duplicate profiles.
    let profiles: VpnProfile[] = JSON.parse(JSON.stringify(getProfiles()))
    // Self-heal accidental duplicates: same profile id, or same entry of this
    // subscription stored twice.
    const seenIds = new Set<string>()
    const seenEntries = new Set<string>()
    profiles = profiles.filter(pr => {
      if (seenIds.has(pr.id)) return false
      seenIds.add(pr.id)
      if (pr.subId === subId && pr.subEntryId) {
        if (seenEntries.has(pr.subEntryId)) return false
        seenEntries.add(pr.subEntryId)
      }
      return true
    })
    let added = 0
    let updated = 0
    const seen = new Set<string>()
    for (const entry of data.servers) {
      seen.add(entry.id)
      const parsed = await profileFromLink(entry.link)
      const name = entry.name?.trim() ? entry.name : parsed.name
      const peer = entry.peer?.trim() ? entry.peer : parsed.peer
      const provider = entry.provider === 'csqtt' ? 'csqtt' as const : parsed.provider
      if (entry.provider === 'csqtt') {
        // Multilink CSQTT always bootstraps TURN through DION, like SRTP
        // entries. The raw csqtt:// link carries no turn, so pin dion:auto
        // here; the CSQTT password still comes from decrypting the link.
        parsed.calls = ['dion:auto']
        parsed.dion = true
      }
      const ix = profiles.findIndex(pr => pr.subId === subId && pr.subEntryId === entry.id)
      if (ix >= 0) {
        profiles[ix] = {
          ...profiles[ix], ...parsed, id: profiles[ix].id, name, peer, provider,
          subId, subEntryId: entry.id, createdAt: profiles[ix].createdAt, updatedAt: Date.now()
        }
        updated++
      } else {
        profiles.push({
          ...parsed, name, peer, provider, subId, subEntryId: entry.id,
          createdAt: Date.now(), updatedAt: Date.now()
        })
        added++
      }
    }
    const before = profiles.length
    profiles = profiles.filter(pr => !(pr.subId === subId && pr.subEntryId && !seen.has(pr.subEntryId)))
    const removed = before - profiles.length
    setProfiles(profiles)
    if (getSelectedId() && !profiles.some(pr => pr.id === getSelectedId())) {
      setSelectedId(profiles[0]?.id ?? null)
    }
    const subs = getSubscriptions()
    const stored: StoredSubscription = {
      id: subId, url,
      name: data.name || subs.find(s => s.id === subId)?.name || 'Мультиссылка',
      updatedAt: data.updatedAt, lastSyncAt: Date.now(),
      entryIds: data.servers.map(s => s.id)
    }
    const six = subs.findIndex(s => s.id === subId)
    if (six >= 0) subs[six] = stored; else subs.push(stored)
    setSubscriptions(subs)
    notify('profiles', profiles)
    ok('import', `Подписка «${stored.name}»: +${added} ~${updated} -${removed}`)
    return { subscription: stored, added, updated, removed }
  }

  const applySubscription = (urlRaw: string) => withSubLock(() => applySubscriptionLocked(urlRaw))

  ipcMain.handle('sub:import', async (_e, url: string) => applySubscription(url))
  ipcMain.handle('sub:refresh', async (_e, id?: string) => {
    const subs = getSubscriptions().filter(s => !id || s.id === id)
    const out: Array<Awaited<ReturnType<typeof applySubscription>>> = []
    let firstErr: unknown
    for (const s of subs) {
      try { out.push(await applySubscription(s.url)) }
      catch (e) { if (firstErr === undefined) firstErr = e; warn('import', `Подписка «${s.name}» не обновилась: ${String(e)}`) }
    }
    // One dead subscription must not block the others; surface the error only
    // when nothing at all could be refreshed (or a single one was requested).
    if (firstErr !== undefined && (out.length === 0 || id)) throw firstErr
    return out
  })
  ipcMain.handle('sub:list', () => getSubscriptions())
  ipcMain.handle('sub:delete', (_e, id: string) => {
    setSubscriptions(getSubscriptions().filter(s => s.id !== id))
    const profiles = getProfiles().filter(p => p.subId !== id)
    setProfiles(profiles)
    if (getSelectedId() && !profiles.some(p => p.id === getSelectedId())) {
      setSelectedId(profiles[0]?.id ?? null)
    }
    notify('profiles', profiles)
  })
  // Fast ICMP availability (not a tunnel test): keyed by host, null = down.
  ipcMain.handle('sub:ping', (_e, targets: string[]) => pingHosts(targets || []))

  ipcMain.handle('owner-sub:list', () => getOwnerSubscriptions())
  ipcMain.handle('owner-sub:save', (_e, o: OwnerSubscription) => {
    const list = getOwnerSubscriptions()
    const ix = list.findIndex(x => x.id === o.id)
    if (ix >= 0) list[ix] = o; else list.push(o)
    setOwnerSubscriptions(list)
  })
  ipcMain.handle('owner-sub:delete', (_e, id: string) =>
    setOwnerSubscriptions(getOwnerSubscriptions().filter(x => x.id !== id)))
  ipcMain.handle('sub:publish', async (_e, serverId: string, token: string, subPort: number, payload: string) => {
    const s = getServers().find(x => x.id === serverId)
    if (!s) throw new Error('Сервер-хостер подписки не найден')
    const port = Number(subPort) || 18080
    await engine.call('srtp.admin', {
      action: 'sub.publish', host: s.host, port: Number(s.sshPort) || 22,
      user: s.sshUser || 'root', password: s.sshPassword ?? '', token, subPort: port, payload
    })
    return { url: `http://${s.host}:${port}/sub/${token}` }
  })
  ipcMain.handle('sub:unpublish', async (_e, serverId: string, token: string) => {
    const s = getServers().find(x => x.id === serverId)
    if (!s) throw new Error('Сервер-хостер подписки не найден')
    await engine.call('srtp.admin', {
      action: 'sub.delete', host: s.host, port: Number(s.sshPort) || 22,
      user: s.sshUser || 'root', password: s.sshPassword ?? '', token
    })
  })
  ipcMain.handle('import:file', async (_e, path: string) => {
    const { readFileSync } = await import('fs')
    const text = readFileSync(path, 'utf8')
    const list = getProfiles()
    const added: VpnProfile[] = []
    for (const line of text.split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
      try {
        const p = line.startsWith('{') ? parseLink(`vbridge://${Buffer.from(line).toString('base64')}`) : parseLink(line)
        list.push(p); added.push(p)
      } catch { warn('import', `Не удалось разобрать строку: ${line.slice(0, 50)}`) }
    }
    setProfiles(list)
    notify('profiles', list)
    return added
  })
  ipcMain.handle('export:link', (_e, id: string) => {
    const p = getProfiles().find(x => x.id === id)
    if (!p) throw new Error('Профиль не найден')
    return profileToLink(p)
  })

  ipcMain.handle('split:get', () => getSplit())
  ipcMain.handle('split:save', (_e, s: SplitConfig) => { setSplit(s); info('split', 'Правила обновлены') })

  ipcMain.handle('settings:get', () => getSettings())
  ipcMain.handle('settings:save', (_e, s: AppSettings) => {
    setSettings(s)
    applyAutostart(!!s.autoStart)
    info('settings', 'Настройки сохранены')
  })
  ipcMain.handle('logs:get', () => getLogs())
  ipcMain.handle('logs:clear', () => { setLogs([]) })

  ipcMain.handle('server:list', () => getServers())
  ipcMain.handle('server:save', (_e, s: ServerConfig) => {
    const list = getServers()
    const item = { ...s, id: s.id || `s_${Date.now().toString(36)}` }
    const idx = list.findIndex(x => x.id === item.id)
    if (idx >= 0) list[idx] = item; else list.push(item)
    setServers(list)
    info('server', `Сохранён сервер ${item.name}`)
  })
  ipcMain.handle('server:delete', (_e, id: string) => setServers(getServers().filter(s => s.id !== id)))
  ipcMain.handle('srtp.admin', async (_e, req: { action: string; host: string; port: number; user?: string; password: string; label?: string; clientId?: string; token?: string; subPort?: number; payload?: string; webUser?: string; webPassword?: string }) => {
    if (!req?.host) throw new Error('Сервер не выбран')
    return engine.call('srtp.admin', req)
  })
  ipcMain.handle('server:state', async (_e, id: string) => {
    const s = getServers().find(x => x.id === id)
    if (!s) throw new Error('Сервер не найден')
    try { return await engine.call('server.state', { id, host: s.host }) }
    catch { return { installed: false, clients: [] } }
  })
  ipcMain.handle('server:deploy', async (_e, id: string, reinstall: boolean) => {
    const s = getServers().find(x => x.id === id)
    if (!s) throw new Error('Сервер не найден')
    const kind = s.type === 'csqtt' ? 'csqtt' : 'srtp'
    info('server', `Развёртывание ${kind.toUpperCase()} на ${s.host}${reinstall ? ' (переустановка)' : ''}`)
    const res = await engine.call('srtp.admin', {
      action: 'deploy', kind, host: s.host, port: Number(s.sshPort) || 22, user: s.sshUser,
      password: s.sshPassword ?? '', reinstall,
      peerPort: Number(s.tunnelPort) || 0, webPort: Number(s.webPort) || 0, webUser: s.webUser,
      webPassword: s.webPassword, mainPassword: s.webPassword, dns: s.dns
    }, 900000) as { ok?: boolean; message?: string; output?: string }
    if (res?.ok === false) throw new Error(res.message ?? 'ошибка развёртывания')
    return { ok: true, output: res?.output ?? '' }
  })
  ipcMain.handle('server:clients', async (_e, id: string) => {
    const r = await engine.call('server.clients', { id })
    return (r as { clients?: ServerClient[] })?.clients ?? []
  })
  ipcMain.handle('server:client-save', (_e, serverId: string, client: ServerClient) =>
    engine.call('server.client-save', { serverId, client }))
  ipcMain.handle('server:client-delete', (_e, serverId: string, clientId: string) =>
    engine.call('server.client-delete', { serverId, clientId }))

  ipcMain.handle('auth:get', () => getAuth())

  const DION_TRUSTED_HOSTS = new Set(['dion.vc', 'api.dion.vc', 'api-clients.dion.vc', 'auth.dion.vc'])
  const DION_AUTH_PATHS = new Set([
    '/v2/users/login/web', '/platform/v1/auth/refresh/web', '/platform/v1/auth/login/qr-code/hash',
    '/platform/v2/auth/auth-providers/dion/login/password', '/platform/v1/auth/auth-providers/dion/login',
    '/platform/v1/auth/auth-providers/dion/login/hash', '/platform/v2/auth/auth-providers/dion/login',
    '/platform/v2/auth/auth-providers/dion/login/hash', '/platform/v2/auth/login/hash/mobile'
  ])
  const trustedDionHost = (domain: string) => DION_TRUSTED_HOSTS.has(domain.replace(/^\./, '').toLowerCase())
  // Capture access/refresh tokens from response bodies of trusted auth endpoints
  // (the cookies may be written later or be HttpOnly-only), same as iOS.
  const DION_CAPTURE_SCRIPT = `(() => {
    if (window.__vbridgeDIONAuthCapture) return; window.__vbridgeDIONAuthCapture = true;
    window.__vbridgeDIONCaptured = window.__vbridgeDIONCaptured || null;
    const hosts = new Set(${JSON.stringify([...DION_TRUSTED_HOSTS])});
    const paths = new Set(${JSON.stringify([...DION_AUTH_PATHS])});
    function allowed(source){ try { const u = new URL(source, location.href);
      return u.protocol==='https:' && !u.username && !u.password && (!u.port||u.port==='443') && hosts.has(u.hostname);
    } catch(_) { return false; } }
    function deep(body, keys, depth){ if (!body || typeof body!=='object' || depth>6) return '';
      for (const k of keys) { const v = body[k]; if (typeof v==='string' && v) return v; }
      for (const k of Object.keys(body)) { const v = body[k]; if (v && typeof v==='object') { const r = deep(body[k], keys, depth+1); if (r) return r; } } return ''; }
    function capture(source, body){ if (!allowed(source) || !body) return;
      const access = deep(body, ['access_token','accessToken'], 0);
      if (!access) return;
      const refresh = deep(body, ['refresh_token','refreshToken'], 0);
      const cur = window.__vbridgeDIONCaptured || {}; cur.access = access;
      if (refresh) cur.refresh = refresh; window.__vbridgeDIONCaptured = cur; }
    if (typeof window.fetch==='function'){ const orig = window.fetch;
      window.fetch = function(){ return orig.apply(this, arguments).then(r => { if (r.ok && allowed(r.url)) r.clone().json().then(b=>capture(r.url,b)).catch(()=>{}); return r; }); }; }
    if (typeof XMLHttpRequest!=='undefined'){ const send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function(){ this.addEventListener('load', () => { if (this.status<200||this.status>=300||!allowed(this.responseURL)) return;
        try { const body = this.responseType==='json' ? this.response : (!this.responseType||this.responseType==='text') ? JSON.parse(this.responseText) : null; capture(this.responseURL, body); } catch(_){} }, {once:true});
        return send.apply(this, arguments); }; }
  })();`

  const openAuthWindow = (kind: 'vk' | 'dion'): { win: BrowserWindow; ready: Promise<void> } => {
    const win = new BrowserWindow({
      width: 1020, height: 720, title: kind === 'vk' ? 'Авторизация VK' : 'Авторизация DION',
      backgroundColor: '#0b1020', autoHideMenuBar: true,
      webPreferences: { partition: `persist:vbridge-${kind}`, sandbox: false }
    })
    let done = false
    let resolveReady!: () => void
    let rejectReady!: (e: Error) => void
    const ready = new Promise<void>((res, rej) => { resolveReady = res; rejectReady = rej })
    const finish = () => {
      if (done) return
      done = true
      clearInterval(poll)
      // Stop the SPA before closing so a single-use refresh token can't rotate.
      try { win.webContents.stop() } catch { /* ignore */ }
      // Close the auth window; resolve only after it is gone.
      win.close()
      resolveReady()
    }
    let winCapture: { access?: string; refresh?: string } = {}
    let checking = false
    let soon: NodeJS.Timeout | undefined
    const checkNow = async () => {
      if (checking || done) return
      checking = true
      try {
        const cookies = await win.webContents.session.cookies.get({})
        if (kind === 'vk') {
          const remix = cookies.find(c => c.name === 'remixsid' && /(^|\.)vk\.(ru|com)$/.test(c.domain ?? ''))
          if (!remix) return
          const pCookie = cookies.find(c => c.name === 'p' && /(^|\.)login\.vk\.(ru|com)$/.test(c.domain ?? ''))
          const header = `remixsid=${remix.value ?? ''}${pCookie ? `; p=${pCookie.value ?? ''}` : ''}`
          const expires = Math.min((remix.expirationDate ?? Number.MAX_SAFE_INTEGER / 1000) * 1000, Date.now() + 30 * 86400_000)
          setAuth({ ...getAuth(), vk: { authorized: true, cookie: header, expiresAt: expires } })
          info('auth', 'Сессия VK сохранена')
          notify('auth', getAuth())
          finish()
        } else {
          // DION: access/refresh from captured response body OR trusted cookie.
          const now = Date.now()
          const trusted = cookies.filter(c =>
            trustedDionHost(c.domain ?? '') && !!c.value && (c.expirationDate ? c.expirationDate * 1000 > now : true))
          const refreshCookie = trusted.find(c => c.name === 'vc-refresh-token')
          const accessCookie = trusted.find(c => c.name === 'vc-authentication-token' || c.name === 'vc-access-token')
          let captured: { access?: string; refresh?: string } | null = null
          try { captured = await win.webContents.executeJavaScript('window.__vbridgeDIONCaptured').catch(() => null) } catch { /* ignore */ }
          let stored: { access?: string; refresh?: string } | null = null
          try {
            stored = await win.webContents.executeJavaScript(
              `({access: (localStorage.getItem('vc-authentication-token')||localStorage.getItem('vc-access-token')||''), refresh: (localStorage.getItem('vc-refresh-token')||'')})`
            ).catch(() => null)
          } catch { /* ignore */ }
          const access = captured?.access || winCapture.access || stored?.access || accessCookie?.value
          const refresh = captured?.refresh || winCapture.refresh || stored?.refresh || refreshCookie?.value
          if (!access) {
            const names = cookies.map(c => `${c.domain}:${c.name}`).slice(0, 40).join(',')
            info('auth', `DION опрос: access=нет refresh=${refresh ? 'есть' : 'нет'} captured=${!!captured} names=${names || '—'}`)
            return
          }
          info('auth', `DION: access найден (${captured?.access ? 'тело' : winCapture.access ? 'Authorization' : stored?.access ? 'localStorage' : 'cookie'}), refresh=${refresh ? 'есть' : 'нет'}`)
          const refreshExpiresAt = (refreshCookie?.value === refresh && refreshCookie?.expirationDate)
            ? Math.floor(refreshCookie.expirationDate) : Math.floor(now / 1000 + 30 * 86400)
          const record = {
            authorization_id: `dion-${Date.now()}`, access_token: access,
            refresh_token: refresh || access, refresh_expires_at: refreshExpiresAt
          }
          setAuth({ ...getAuth(), dion: { authorized: true, record, expiresAt: refreshExpiresAt * 1000 } })
          info('auth', 'Сессия DION сохранена')
          notify('auth', getAuth())
          finish()
        }
      } catch { /* ignore cookie read errors while navigating */ }
      finally { checking = false }
    }
    const poll = setInterval(checkNow, 1000)
    const pollSoon = () => { clearTimeout(soon); soon = setTimeout(checkNow, 250) }
    if (kind === 'dion') {
      const inject = () => { win.webContents.executeJavaScript(DION_CAPTURE_SCRIPT).catch(() => {}) }
      win.webContents.on('dom-ready', inject)
      win.webContents.on('did-navigate', inject)
      win.webContents.on('did-navigate-in-page', inject)

      // Network-level capture: works even if the page is an SPA and tokens
      // arrive as Set-Cookie on a cross-origin auth/refresh response.
      const dionSession = win.webContents.session
      const isDionUrl = (u?: string) => !!u && /^https:\/\/([a-z0-9-]+\.)*dion\.vc\//i.test(u)
      dionSession.webRequest.onBeforeSendHeaders({ urls: ['*://*.dion.vc/*'] }, (details, cb) => {
        try {
          const h = details.requestHeaders || {}
          for (const [name, value] of Object.entries(h)) {
            if (name.toLowerCase() === 'authorization' && /^Bearer\s+/i.test(String(value))) {
              const token = String(value).replace(/^Bearer\s+/i, '').trim()
              if (token && token.length < 65536) {
                const cur = winCapture
                if (cur.access !== token) info('auth', 'DION: access-token из Authorization')
                cur.access = token
                winCapture = cur
              }
            }
          }
        } catch { /* ignore */ }
        cb({ requestHeaders: details.requestHeaders })
      })
      dionSession.webRequest.onHeadersReceived({ urls: ['*://*.dion.vc/*'] }, (details, cb) => {
        try {
          const headers = details.responseHeaders || {}
          for (const [name, values] of Object.entries(headers)) {
            if (name.toLowerCase() !== 'set-cookie') continue
            for (const line of (Array.isArray(values) ? values : [values ?? ''])) {
              const m = /(^|;\s*)vc-(access|authentication|refresh)-token=([^;]+)/i.exec(String(line))
              if (!m) continue
              const val = decodeURIComponent(m[3])
              if (val) {
                const cur = winCapture
                if (m[2].toLowerCase() === 'refresh') cur.refresh = val
                else cur.access = val
                winCapture = cur
                info('auth', `DION: Set-Cookie ${m[2].toLowerCase()}-token найден`)
              }
            }
          }
        } catch { /* ignore */ }
        cb({ responseHeaders: details.responseHeaders })
      })
      dionSession.webRequest.onCompleted({ urls: ['*://*.dion.vc/*'] }, details => {
        if (isDionUrl(details.url)) pollSoon()
      })
      pollSoon()
    }
    // If the user closes the window manually before signing in, stop waiting.
    win.on('closed', () => { clearInterval(poll); if (!done) { done = true; rejectReady(new Error('Окно закрыто')) } })
    return { win, ready }
  }

  ipcMain.handle('auth:vk-start', () => {
    info('auth', 'Открытие авторизации VK')
    const { win, ready } = openAuthWindow('vk')
    win.loadURL('https://vk.ru/')
    return ready
  })
  ipcMain.handle('auth:dion-start', async () => {
    info('auth', 'Открытие авторизации DION')
    // Fresh login: wipe the stored session partition and the local record so
    // the DION login page is shown instead of auto-entering the old account.
    try {
      const s = session.fromPartition('persist:vbridge-dion')
      await s.clearStorageData()
      await s.clearCache()
    } catch (e) { warn('auth', `Не удалось очистить сессию DION: ${String(e)}`) }
    setAuth({ ...getAuth(), dion: { authorized: false, record: undefined } })
    notify('auth', getAuth())
    const { win, ready } = openAuthWindow('dion')
    win.loadURL('https://dion.vc/auth/?referrer=https%3A%2F%2Fdion.vc%2F')
    return ready
  })
  ipcMain.handle('auth:vk-logout', () => {
    setAuth({ ...getAuth(), vk: { authorized: false, cookie: undefined } })
    notify('auth', getAuth())
  })
  ipcMain.handle('auth:dion-logout', () => {
    setAuth({ ...getAuth(), dion: { authorized: false, record: undefined } })
    notify('auth', getAuth())
  })

  ipcMain.handle('update:check', async () => {
    info('update', 'Проверка обновлений…')
    return checkForUpdates(false)
  })
  ipcMain.handle('shell:open', (_e, url: string) => shell.openExternal(url))
  ipcMain.handle('panel:open', (_e, url: string) => {
    const win = new BrowserWindow({
      width: 1100, height: 760, title: 'Панель CSQTT', autoHideMenuBar: true,
      backgroundColor: '#0b1020', webPreferences: { sandbox: true }
    })
    // The panel uses a self-signed certificate on the user's own server.
    try {
      const host = new URL(url).hostname
      win.webContents.session.setCertificateVerifyProc((req, cb) => {
        cb(req.hostname === host ? 0 : -3)
      })
    } catch { /* ignore malformed url */ }
    win.loadURL(url)
  })

  ipcMain.on('window:minimize', () => BrowserWindow.getFocusedWindow()?.minimize())
  ipcMain.on('window:maximize', () => {
    const w = BrowserWindow.getFocusedWindow()
    if (w?.isMaximized()) w.unmaximize(); else w?.maximize()
  })
  ipcMain.on('window:close', () => BrowserWindow.getFocusedWindow()?.close())
  ipcMain.on('window:tray', onTray)

  info('ipc', 'Обработчики зарегистрированы')
}
