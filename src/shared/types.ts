export type Provider = 'wdtt' | 'csqtt' | 'srtp' | 'wg' | 'turn'

export type ConnState = 'disconnected' | 'connecting' | 'connected' | 'disconnecting' | 'error'

export interface VpnProfile {
  id: string
  name: string
  provider: Provider
  /** VK call URL / hash used to bootstrap TURN credentials */
  calls: string[]
  /** CSQTT access token (stored outside the profile JSON, like iOS Keychain) */
  token?: string
  /** WireGuard/AMNEZIA peer address */
  peer?: string
  listen?: string
  /** Number of TURN connections */
  n?: number
  turnHost?: string
  turnPort?: string
  udp?: boolean
  /** WireGuard config body ([Interface] ... [Peer] ...) */
  wg?: string
  /** DION provider for this profile */
  dion?: boolean
  /** SRTP / WDTT extras */
  fingerprint?: string
  clientId?: string
  streamLimit?: number
  validityDays?: number
  createdAt?: number
  updatedAt?: number
}

export interface ConnectionStatus {
  state: ConnState
  profileId?: string
  profileName?: string
  provider?: Provider
  relayIp?: string
  startedAt?: number
  connections?: number
  trafficIn?: number
  trafficOut?: number
  pings?: { cloudflare?: number; google?: number; yandex?: number }
  bypass?: boolean
  trustedWifi?: boolean
  error?: string
}

export type LogLevel = 'info' | 'ok' | 'warn' | 'err'

export interface LogEntry {
  time: number
  level: LogLevel
  tag: string
  message: string
}

export type SplitMode = 'direct' | 'tunnel'

export interface SplitRule {
  id: string
  value: string
}

export interface SplitConfig {
  enabled: boolean
  mode: SplitMode
  domains: SplitRule[]
  cidrs: SplitRule[]
  ips: SplitRule[]
}

export type Theme = 'system' | 'light' | 'dark'

export interface AppSettings {
  theme: Theme
  autoStart: boolean
  startMinimized: boolean
  checkUpdates: boolean
  manualCaptcha: boolean
  useVkAccount: boolean
  useDion: boolean
  multiThread: boolean
  verboseLogs?: boolean
  trustedWifi: {
    enabled: boolean
    flowConnect: boolean
    ssids: string[]
  }
  engine: {
    mode: 'native' | 'simulated'
    port?: number
    secret?: string
  }
}

export interface ServerConfig {
  id: string
  name: string
  host: string
  sshPort: number
  sshUser: string
  sshPassword?: string
  type: 'wdtt-simple' | 'wdtt' | 'wdtt-plus' | 'csqtt' | 'srtp' | 'existing'
  tunnelPort?: number
  webPort?: number
  webUser?: string
  webPassword?: string
  dns?: string
  arch?: string
}

export interface ServerClient {
  id: string
  name: string
  enabled: boolean
  expiry?: number
  traffic?: number
  limit?: number
  localPort?: number
  peerPort?: number
  calls?: string[]
}

export interface ServerState {
  installed: boolean
  version?: string
  health?: boolean
  clients: ServerClient[]
}

export interface SrtpClient {
  id: string
  label: string
  address: string
  public_key: string
  created_at: number
  config: string
}

export interface SrtpAdminResult {
  ok: boolean
  message?: string
  clients?: SrtpClient[]
  output?: string
  srtp_port?: number
  csqtt_port?: number
  srtp_state?: string
  csqtt_state?: string
  srtp_installed?: boolean
  csqtt_installed?: boolean
  web_port?: number
  web_user?: string
  web_password?: string
  accounts?: Array<{ name: string; ip: string; link: string; up: number; down: number; active: boolean }>
}

export interface SrtpAdminRequest {
  action: 'list' | 'create' | 'delete' | 'tune' | 'deploy' | 'detect' | 'panel' | 'info' | 'panel.clients'
  host: string
  port: number
  user?: string
  password: string
  label?: string
  clientId?: string
}

export interface AuthState {
  vk: { authorized: boolean; expiresAt?: number; login?: string; cookie?: string; links?: string[] }
  dion: { authorized: boolean; expiresAt?: number; login?: string; record?: unknown }
}

export interface UpdateInfo {
  available: boolean
  version?: string
  url?: string
  notes?: string
}

export interface VBridgeApi {
  getProfiles(): Promise<VpnProfile[]>
  saveProfile(profile: VpnProfile): Promise<void>
  deleteProfile(id: string): Promise<void>
  selectProfile(id: string): Promise<void>
  getSelectedProfile(): Promise<string | null>

  connect(id?: string): Promise<void>
  disconnect(): Promise<void>
  getStatus(): Promise<ConnectionStatus>
  setBypass(enabled: boolean): Promise<void>

  importLink(link: string): Promise<VpnProfile>
  importFile(path: string): Promise<VpnProfile[]>
  exportLink(profileId: string): Promise<string>

  getSplit(): Promise<SplitConfig>
  saveSplit(config: SplitConfig): Promise<void>

  getSettings(): Promise<AppSettings>
  saveSettings(settings: AppSettings): Promise<void>

  getLogs(): Promise<LogEntry[]>
  clearLogs(): Promise<void>

  listServers(): Promise<ServerConfig[]>
  saveServer(server: ServerConfig): Promise<void>
  deleteServer(id: string): Promise<void>
  srtpAdmin(req: SrtpAdminRequest): Promise<SrtpAdminResult>
  getServerState(id: string): Promise<ServerState>
  deployServer(id: string, reinstall?: boolean): Promise<void>
  listClients(id: string): Promise<ServerClient[]>
  saveClient(serverId: string, client: ServerClient): Promise<void>
  deleteClient(serverId: string, clientId: string): Promise<void>

  getAuth(): Promise<AuthState>
  startVkAuth(): Promise<void>
  startDionAuth(): Promise<void>
  logoutVk(): Promise<void>
  logoutDion(): Promise<void>

  checkUpdate(): Promise<UpdateInfo>
  openExternal(url: string): Promise<void>
  openPanel(url: string): Promise<void>

  isElevated(): Promise<boolean>
  relaunchElevated(): Promise<boolean>

  onEvent(event: string, handler: (payload: unknown) => void): () => void
  minimize(): void
  maximize(): void
  close(): void
  hideToTray(): void
}
