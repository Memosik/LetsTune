import type { Provider, VpnProfile } from '../shared/types'

function decodeBase64(input: string): string {
  let s = input.replace(/-/g, '+').replace(/_/g, '/')
  while (s.length % 4) s += '='
  return Buffer.from(s, 'base64').toString('utf8')
}

/** Parses the same link formats the iOS app accepts. */
export function parseLink(link: string): VpnProfile {
  const raw = link.trim()
  const id = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
  const base: VpnProfile = { id, name: 'Импортированный профиль', provider: 'wg', calls: [] }

  if (raw.startsWith('vbridge://')) {
    const payload = raw.slice('vbridge://'.length)
    let json: Record<string, unknown>
    try { json = JSON.parse(decodeBase64(payload)) }
    catch { json = JSON.parse(decodeURIComponent(payload)) }
    const mode = String(json.transportMode ?? json.mode ?? '').toLowerCase()
    const provider = mapMode(mode, json)
    const link = String(json.vkLink ?? json.turn ?? '')
    const calls = Array.isArray(json.calls) ? json.calls.map(String)
      : Array.isArray(json.hashes) ? json.hashes.map(String)
      : link ? [link] : []
    return {
      ...base,
      name: String(json.name ?? json.profileName ?? base.name),
      provider,
      calls: json.useDION === true ? ['dion:auto'] : calls,
      dion: json.useDION === true,
      turnHost: String(json.turnHost ?? ''), turnPort: String(json.turnPort ?? ''),
      udp: json.udp !== false && json.useUDP !== false, n: Number(json.n ?? json.nValue ?? json.workers ?? 16),
      peer: String(json.peer ?? json.peerAddr ?? ''), listen: String(json.listen ?? json.listenAddr ?? '127.0.0.1:9000'),
      wg: String(json.wg ?? json.wgQuickConfig ?? ''),
      token: String(json.token ?? json.csqttPassword ?? json.wdttPassword ?? json.wrapAPassword ?? ''),
      fingerprint: String(json.wdttFingerprint ?? json.fingerprint ?? 'auto')
    }
  }

  if (raw.startsWith('csqtt://')) {
    // Encrypted CSQTT 2.5 link. The Go bridge decrypts it; store the raw link
    // in `wg` until the first connection resolves it.
    return { ...base, name: raw.split('#')[1] ? decodeURIComponent(raw.split('#')[1]) : 'CSQTT 2.5',
      provider: 'csqtt', calls: [], wg: raw }
  }

  if (raw.startsWith('wdtt://')) {
    const body = raw.slice('wdtt://'.length).split('#')[0]
    const parts = body.split(':')
    const host = parts[0] ?? ''
    return { ...base, name: `WDTT ${host}`, provider: 'wdtt', peer: host,
      calls: parts.slice(4).filter(Boolean) }
  }

  if (raw.startsWith('vkturnproxy://')) {
    const url = new URL(raw)
    const data = url.searchParams.get('data')
    let json: Record<string, unknown> = {}
    try { if (data) json = JSON.parse(decodeBase64(data)) } catch { /* ignore */ }
    return { ...base, name: String(json.name ?? 'VK TURN Proxy'), provider: 'srtp',
      calls: Array.isArray(json.calls) ? json.calls.map(String) : [],
      wg: String(json.wg ?? '') }
  }

  if (raw.startsWith('[Interface]')) {
    // A bare wg-quick config (e.g. copied from a server client). It belongs to
    // the SRTP mode: the endpoint is the local TURN bridge placeholder.
    const address = /^\s*Address\s*=\s*([^\n,]+)/im.exec(raw)?.[1]?.trim() ?? ''
    return {
      ...base,
      name: address ? `SRTP ${address.split('/')[0]}` : 'SRTP конфиг',
      provider: 'srtp',
      listen: '127.0.0.1:9000',
      n: 30,
      udp: true,
      wg: raw
    }
  }

  throw new Error('Неизвестный формат ссылки')
}

function mapMode(mode: string, json: Record<string, unknown>): Provider {
  switch (mode) {
    case 'wdtt': return 'wdtt'
    case 'csqtt': return 'csqtt'
    case 'srtp': case 'srtpcommunity': case 'srtp-community': return 'srtp'
    case 'wg': case 'wireguard': return 'wg'
    case 'turn': return 'turn'
    default:
      if (json.wg || json.wgQuickConfig) return 'wg'
      if (json.useDION) return 'csqtt'
      return 'wg'
  }
}

/** iOS-compatible vbridge:// link. */
export function profileToLink(p: VpnProfile): string {
  const json: Record<string, unknown> = {
    name: p.name,
    mode: providerToMode(p.provider),
    transportMode: providerToMode(p.provider),
    turn: p.calls?.[0] ?? '',
    vkLink: p.calls?.[0] ?? '',
    useDION: p.dion === true,
    peer: p.peer ?? '', peerAddr: p.peer ?? '',
    listen: p.listen ?? '127.0.0.1:9000', listenAddr: p.listen ?? '127.0.0.1:9000',
    n: p.n ?? 16, nValue: p.n ?? 16,
    turnHost: p.turnHost ?? '', turnPort: p.turnPort ?? '', udp: p.udp !== false, useUDP: p.udp !== false,
    wg: p.wg ?? '', wgQuickConfig: p.wg ?? '',
    calls: p.calls ?? [],
    wdttPassword: p.token ?? '', csqttPassword: p.token ?? '',
    wdttFingerprint: p.fingerprint ?? 'auto'
  }
  return `vbridge://${Buffer.from(JSON.stringify(json)).toString('base64')}`
}

function providerToMode(p: Provider): string {
  switch (p) {
    case 'wdtt': return 'wdtt'
    case 'csqtt': return 'csqtt'
    case 'srtp': return 'srtp'
    case 'wg': return 'wg'
    case 'turn': return 'turn'
    default: return 'wg'
  }
}
