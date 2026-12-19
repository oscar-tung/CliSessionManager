import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { homedir } from 'node:os'
import type { Api, StreamEvent } from '../shared/types'

const api: Api = {
  homeDir: homedir(),
  platform: process.platform,
  checkClis: (force) => ipcRenderer.invoke('cli:check', force),
  getCapabilities: (p) => ipcRenderer.invoke('cli:capabilities', p),
  mcpList: (p, cwd) => ipcRenderer.invoke('cli:mcpList', p, cwd),
  mcpRun: (p, args, cwd) => ipcRenderer.invoke('cli:mcpRun', p, args, cwd),
  runCliCommand: (p, args, cwd) => ipcRenderer.invoke('cli:runCommand', p, args, cwd),
  listPlugins: (p, cwd) => ipcRenderer.invoke('cli:listPlugins', p, cwd),
  getUsage: (p) => ipcRenderer.invoke('cli:getUsage', p),
  readCliConfig: (p) => ipcRenderer.invoke('cli:readConfig', p),
  listSessions: (p) => ipcRenderer.invoke('sessions:list', p),
  loadTranscript: (p, id) => ipcRenderer.invoke('sessions:transcript', p, id),
  listSkills: (p, cwd) => ipcRenderer.invoke('skills:list', p, cwd),
  deleteSession: (p, id) => ipcRenderer.invoke('sessions:delete', p, id),
  deleteSessions: (p, ids) => ipcRenderer.invoke('sessions:deleteMany', p, ids),
  updateMeta: (p, id, patch) => ipcRenderer.invoke('sessions:updateMeta', p, id, patch),
  rememberCwd: (p, id, cwd) => ipcRenderer.invoke('sessions:rememberCwd', p, id, cwd),
  pickFolder: (d) => ipcRenderer.invoke('dialog:pickFolder', d),
  ensureScratchDir: () => ipcRenderer.invoke('session:ensureScratchDir'),
  sessionMenu: (o) => ipcRenderer.invoke('menu:session', o),
  copyText: (t) => ipcRenderer.send('clipboard:write', t),
  revealFolder: (p) => ipcRenderer.send('shell:reveal', p),
  openExternal: (u) => ipcRenderer.send('shell:openExternal', u),
  openInTerminal: (p, id, cwd) => ipcRenderer.invoke('shell:openInTerminal', p, id, cwd),
  getAuthStatus: (p) => ipcRenderer.invoke('auth:status', p),
  cliLogin: (p, mode, cwd) => ipcRenderer.invoke('auth:login', p, mode, cwd),
  cancelCliLogin: (p) => ipcRenderer.invoke('auth:cancelLogin', p),
  cliLogout: (p, cwd) => ipcRenderer.invoke('auth:logout', p, cwd),
  openAuthTerminal: (p, action, extraArgs, cwd) =>
    ipcRenderer.invoke('auth:openTerminal', p, action, extraArgs, cwd),
  getPathForFile: (f) => webUtils.getPathForFile(f),
  notify: (t, b, k) => ipcRenderer.send('notify:show', t, b, k),
  onFocusSession: (cb) => {
    ipcRenderer.on('session:focus', (_e, k: string) => cb(k))
  },
  sendPrompt: (o) => ipcRenderer.invoke('prompt:send', o),
  stopPrompt: (k) => ipcRenderer.invoke('prompt:stop', k),
  replyPermission: (k, reqId, optId) => ipcRenderer.invoke('stream:replyPermission', k, reqId, optId),
  onStreamEvent: (cb) => {
    ipcRenderer.on('stream:event', (_e, ev: StreamEvent) => cb(ev))
  }
}

contextBridge.exposeInMainWorld('api', api)
