import { ipcMain, BrowserWindow, session, shell } from 'electron'
import type { AppSettings, AuthState, ServerClient, ServerConfig, SplitConfig, VpnProfile } from '../shared/types'
import {
  getAuth, getLogs, getProfiles, getSelectedId, getServers, getSettings, getSplit,
  setAuth, setLogs, setProfiles, setSelectedId, setServers, setSettings, setSplit
} from './store'
import { info, ok, warn, err } from './logger'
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
  ipcMain.handle('vpn:connect', async (_e, id?: string) => {
    const profile = getProfiles().find(p => p.id === id) ??
      getProfiles().find(p => p.id === getSelectedId())
    if (!profile) throw new Error('Профиль не выбран')
    setSelectedId(profile.id)
    info('vpn', `Подключение: ${profile.name} (${profile.provider})`)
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
  })
  ipcMain.handle('vpn:disconnect', (event) => {
    info('vpn', `disconnect: from=${event.senderFrame?.url ?? 'main'} stack=${new Error().stack?.split('\n').slice(1, 4).join(' | ')}`)
    return engine.disconnect()
  })
  ipcMain.handle('vpn:bypass', (_e, enabled: boolean) => engine.setBypass(enabled))

  ipcMain.handle('import:link', async (_e, link: string) => {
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
    const list = getProfiles()
    list.push(p)
    setProfiles(list)
    setSelectedId(p.id)
    notify('profiles', list)
    ok('import', `Импортирован профиль ${p.name}`)
    return p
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
  ipcMain.handle('srtp.admin', async (_e, req: { action: string; host: string; port: number; user?: string; password: string; label?: string; clientId?: string }) => {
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
