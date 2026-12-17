import { contextBridge, ipcRenderer } from 'electron'
import type { VBridgeApi } from '../shared/types'

const call = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args)

const api: VBridgeApi = {
  getProfiles: () => call('profiles:list'),
  saveProfile: p => call('profiles:save', p),
  deleteProfile: id => call('profiles:delete', id),
  selectProfile: id => call('profiles:select', id),
  getSelectedProfile: () => call('profiles:selected'),

  connect: id => call('vpn:connect', id),
  disconnect: () => call('vpn:disconnect'),
  getStatus: () => call('vpn:status'),
  setBypass: enabled => call('vpn:bypass', enabled),

  importLink: link => call('import:link', link),
  importFile: path => call('import:file', path),
  exportLink: id => call('export:link', id),

  importSubscription: url => call('sub:import', url),
  refreshSubscriptions: id => call('sub:refresh', id),
  listSubscriptions: () => call('sub:list'),
  deleteSubscription: id => call('sub:delete', id),
  pingHosts: targets => call('sub:ping', targets),

  listOwnerSubscriptions: () => call('owner-sub:list'),
  saveOwnerSubscription: sub => call('owner-sub:save', sub),
  deleteOwnerSubscription: id => call('owner-sub:delete', id),
  publishSubscription: (serverId, token, subPort, payload) => call('sub:publish', serverId, token, subPort, payload),
  unpublishSubscription: (serverId, token) => call('sub:unpublish', serverId, token),

  getSplit: () => call('split:get'),
  saveSplit: config => call('split:save', config),

  getSettings: () => call('settings:get'),
  saveSettings: settings => call('settings:save', settings),

  getLogs: () => call('logs:get'),
  clearLogs: () => call('logs:clear'),

  listServers: () => call('server:list'),
  saveServer: server => call('server:save', server),
  deleteServer: id => call('server:delete', id),
  srtpAdmin: req => call('srtp.admin', req),
  getServerState: id => call('server:state', id),
  deployServer: (id, reinstall) => call('server:deploy', id, reinstall),
  listClients: id => call('server:clients', id),
  saveClient: (serverId, client) => call('server:client-save', serverId, client),
  deleteClient: (serverId, clientId) => call('server:client-delete', serverId, clientId),

  getAuth: () => call('auth:get'),
  startVkAuth: () => call('auth:vk-start'),
  startDionAuth: () => call('auth:dion-start'),
  logoutVk: () => call('auth:vk-logout'),
  logoutDion: () => call('auth:dion-logout'),

  checkUpdate: () => call('update:check'),
  openExternal: url => call('shell:open', url),
  openPanel: url => call('panel:open', url),
  isElevated: () => call('app:is-elevated'),
  relaunchElevated: () => call('app:relaunch-elevated'),

  onEvent: (event, handler) => {
    const listener = (_e: unknown, payload: unknown) => handler(payload)
    ipcRenderer.on(`event:${event}`, listener)
    return () => ipcRenderer.removeListener(`event:${event}`, listener)
  },
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  hideToTray: () => ipcRenderer.send('window:tray')
}

contextBridge.exposeInMainWorld('vbridge', api)
