import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { homedir, release } from 'node:os'
import type { Api } from '../shared/types'

const windowsBuild =
  process.platform === 'win32' ? parseInt(release().split('.')[2] || '0', 10) || 0 : 0

const api: Api = {
  homeDir: homedir(),
  platform: process.platform,
  windowsBuild,
  listSessions: (p) => ipcRenderer.invoke('sessions:list', p),
  deleteSession: (p, id) => ipcRenderer.invoke('sessions:delete', p, id),
  deleteSessions: (p, ids) => ipcRenderer.invoke('sessions:deleteMany', p, ids),
  updateMeta: (p, id, patch) => ipcRenderer.invoke('sessions:updateMeta', p, id, patch),
  confirm: (m, d) => ipcRenderer.invoke('dialog:confirm', m, d),
  pickFolder: (d) => ipcRenderer.invoke('dialog:pickFolder', d),
  ensureScratchDir: () => ipcRenderer.invoke('session:ensureScratchDir'),
  sessionMenu: (o) => ipcRenderer.invoke('menu:session', o),
  copyText: (t) => ipcRenderer.send('clipboard:write', t),
  revealFolder: (p) => ipcRenderer.send('shell:reveal', p),
  openExternal: (u) => ipcRenderer.send('shell:openExternal', u),
  getPathForFile: (f) => webUtils.getPathForFile(f),
  notify: (t, b, k) => ipcRenderer.send('notify:show', t, b, k),
  onFocusSession: (cb) => {
    ipcRenderer.on('session:focus', (_e, k: string) => cb(k))
  },
  rememberCwd: (p, id, cwd) => ipcRenderer.invoke('sessions:rememberCwd', p, id, cwd),
  ptyStart: (o) => ipcRenderer.invoke('pty:start', o),
  ptyWrite: (k, d) => ipcRenderer.send('pty:write', k, d),
  ptyResize: (k, c, r) => ipcRenderer.send('pty:resize', k, c, r),
  ptyKill: (k) => ipcRenderer.invoke('pty:kill', k),
  onPtyData: (cb) => {
    ipcRenderer.on('pty:data', (_e, k: string, d: string) => cb(k, d))
  },
  onPtyExit: (cb) => {
    ipcRenderer.on('pty:exit', (_e, k: string, c: number) => cb(k, c))
  }
}

contextBridge.exposeInMainWorld('api', api)
