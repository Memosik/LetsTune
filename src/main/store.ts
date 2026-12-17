import Store from 'electron-store'
import type {
  AppSettings, AuthState, LogEntry, OwnerSubscription, ServerConfig, SplitConfig, StoredSubscription, VpnProfile
} from '../shared/types'

interface StoreSchema {
  profiles: VpnProfile[]
  selectedId: string | null
  settings: AppSettings
  split: SplitConfig
  servers: ServerConfig[]
  subscriptions: StoredSubscription[]
  ownerSubscriptions: OwnerSubscription[]
  auth: AuthState
  logs: LogEntry[]
}

export const store = new Store<StoreSchema>({
  name: 'vbridge',
  defaults: {
    profiles: [],
    selectedId: null,
    settings: {
      theme: 'dark', autoStart: false, startMinimized: false, checkUpdates: true,
      manualCaptcha: false, useVkAccount: false, useDion: false, multiThread: true,
      verboseLogs: false,
      trustedWifi: { enabled: false, flowConnect: false, ssids: [] },
      engine: { mode: 'native' }
    },
    split: { enabled: false, mode: 'direct', domains: [], cidrs: [], ips: [] },
    servers: [],
    subscriptions: [],
    ownerSubscriptions: [],
    auth: { vk: { authorized: false }, dion: { authorized: false } },
    logs: []
  }
})

export const getProfiles = () => store.get('profiles')
export const setProfiles = (p: VpnProfile[]) => store.set('profiles', p)
export const getSelectedId = () => store.get('selectedId')
export const setSelectedId = (id: string | null) => store.set('selectedId', id)

export const getSettings = () => store.get('settings')
export const setSettings = (s: AppSettings) => store.set('settings', s)
export const getSplit = () => store.get('split')
export const setSplit = (s: SplitConfig) => store.set('split', s)

export const getServers = () => store.get('servers')
export const setServers = (s: ServerConfig[]) => store.set('servers', s)
export const getSubscriptions = () => store.get('subscriptions') ?? []
export const setSubscriptions = (s: StoredSubscription[]) => store.set('subscriptions', s)
export const getOwnerSubscriptions = () => store.get('ownerSubscriptions') ?? []
export const setOwnerSubscriptions = (s: OwnerSubscription[]) => store.set('ownerSubscriptions', s)
export const getAuth = () => store.get('auth')
export const setAuth = (a: AuthState) => store.set('auth', a)

export const getLogs = () => store.get('logs')
export const setLogs = (l: LogEntry[]) => store.set('logs', l.slice(-1000))
