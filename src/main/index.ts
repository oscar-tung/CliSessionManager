import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, shell } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { ProviderId, SessionMeta, SessionMenuAction, StartPtyOptions } from '../shared/types'
import { deleteAgySession, listAgySessions } from './providers/agy'
import { deleteClaudeSession, listClaudeSessions } from './providers/claude'
import { deleteCodexSession, listCodexSessions } from './providers/codex'
import { PtyManager } from './pty'

let win: BrowserWindow | null = null
const ptys = new PtyManager((channel, ...args) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
})

// ---- persisted session metadata (custom title, pinned, remembered cwd) ----
const metaFile = () => join(app.getPath('userData'), 'session-meta.json')
const legacyCwdFile = () => join(app.getPath('userData'), 'session-cwd.json')
let metaStore: Record<string, SessionMeta> | null = null

async function loadMetaStore(): Promise<Record<string, SessionMeta>> {
  if (metaStore) return metaStore
  try {
    metaStore = JSON.parse(await fs.readFile(metaFile(), 'utf8'))
  } catch {
    metaStore = {}
    // migrate legacy session-cwd.json if present
    try {
      const legacy: Record<string, string> = JSON.parse(await fs.readFile(legacyCwdFile(), 'utf8'))
      for (const [k, cwd] of Object.entries(legacy)) metaStore[k] = { cwd }
    } catch {
      /* no legacy file */
    }
  }
  return metaStore!
}

async function saveMetaStore() {
  if (!metaStore) return
  await fs.mkdir(app.getPath('userData'), { recursive: true })
  await fs.writeFile(metaFile(), JSON.stringify(metaStore, null, 2))
}

async function updateMeta(provider: ProviderId, id: string, patch: SessionMeta) {
  const store = await loadMetaStore()
  const key = `${provider}:${id}`
  const cur: SessionMeta = { ...(store[key] ?? {}) }
  if ('title' in patch) {
    const t = patch.title?.trim()
    if (t) cur.title = t
    else delete cur.title
  }
  if ('pinned' in patch) {
    if (patch.pinned) cur.pinned = true
    else delete cur.pinned
  }
  if ('cwd' in patch) {
    if (patch.cwd) cur.cwd = patch.cwd
    else delete cur.cwd
  }
  if (Object.keys(cur).length === 0) delete store[key]
  else store[key] = cur
  await saveMetaStore()
}

async function removeMeta(provider: ProviderId, id: string) {
  const store = await loadMetaStore()
  const key = `${provider}:${id}`
  if (key in store) {
    delete store[key]
    await saveMetaStore()
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 780,
    minWidth: 760,
    minHeight: 480,
    backgroundColor: '#1e1e1e',
    title: 'CLI Session Manager',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  // a renderer reload loses all terminals -> don't leave orphan processes
  win.webContents.on('did-start-loading', () => ptys.killAll())
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      win?.webContents.toggleDevTools()
      e.preventDefault()
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

function registerIpc() {
  ipcMain.handle('sessions:list', async (_e, provider: ProviderId) => {
    const store = await loadMetaStore()
    let list
    if (provider === 'claude') {
      list = await listClaudeSessions()
    } else if (provider === 'codex') {
      list = await listCodexSessions()
    } else {
      const known: Record<string, string> = {}
      for (const [k, v] of Object.entries(store)) {
        if (k.startsWith('agy:') && v.cwd) known[k.slice(4)] = v.cwd
      }
      list = await listAgySessions(known)
    }
    return list.map((s) => {
      const m = store[`${provider}:${s.id}`]
      if (!m) return s
      return {
        ...s,
        originalTitle: s.title,
        title: m.title || s.title,
        pinned: Boolean(m.pinned),
        cwd: s.cwd || m.cwd
      }
    })
  })

  ipcMain.handle('sessions:delete', async (_e, provider: ProviderId, id: string) => {
    await ptys.kill(id)
    if (provider === 'claude') await deleteClaudeSession(id)
    else if (provider === 'codex') await deleteCodexSession(id)
    else await deleteAgySession(id)
    await removeMeta(provider, id)
  })

  ipcMain.handle('sessions:deleteMany', async (_e, provider: ProviderId, ids: string[]) => {
    let deleted = 0
    let failed = 0
    for (const id of ids) {
      try {
        await ptys.kill(id)
        if (provider === 'claude') await deleteClaudeSession(id)
        else if (provider === 'codex') await deleteCodexSession(id)
        else await deleteAgySession(id)
        await removeMeta(provider, id)
        deleted++
      } catch {
        failed++
      }
    }
    return { deleted, failed }
  })

  ipcMain.handle('sessions:updateMeta', (_e, provider: ProviderId, id: string, patch: SessionMeta) =>
    updateMeta(provider, id, patch)
  )

  ipcMain.handle('sessions:rememberCwd', (_e, provider: ProviderId, id: string, cwd: string) =>
    updateMeta(provider, id, { cwd })
  )

  ipcMain.handle('dialog:confirm', async (_e, message: string, detail?: string) => {
    const r = await dialog.showMessageBox(win!, {
      type: 'warning',
      buttons: ['刪除', '取消'],
      defaultId: 1,
      cancelId: 1,
      message,
      detail
    })
    return r.response === 0
  })

  ipcMain.handle('dialog:pickFolder', async (_e, defaultPath?: string) => {
    const r = await dialog.showOpenDialog(win!, {
      title: '選擇工作目錄',
      defaultPath,
      properties: ['openDirectory', 'createDirectory']
    })
    return r.canceled ? null : r.filePaths[0]
  })

  ipcMain.handle('session:ensureScratchDir', async () => {
    const dir = join(app.getPath('userData'), 'scratch-workspaces', 'scratch-default')
    await fs.mkdir(dir, { recursive: true })
    return dir
  })

  ipcMain.handle(
    'menu:session',
    (_e, opts?: { pinned?: boolean }) =>
      new Promise<SessionMenuAction>((resolve) => {
        let chosen: SessionMenuAction = null
        const pick = (a: SessionMenuAction) => () => (chosen = a)
        const menu = Menu.buildFromTemplate([
          { label: '開啟', click: pick('open') },
          { label: opts?.pinned ? '取消釘選' : '釘選到最上方', click: pick('pin') },
          { label: '重新命名…', click: pick('rename') },
          { type: 'separator' },
          { label: '複製 resume 指令', click: pick('copy-command') },
          { label: '開啟工作目錄', click: pick('reveal') },
          { type: 'separator' },
          { label: '刪除…', click: pick('delete') }
        ])
        menu.popup({ window: win!, callback: () => setImmediate(() => resolve(chosen)) })
      })
  )

  ipcMain.on('clipboard:write', (_e, text: string) => clipboard.writeText(text))
  ipcMain.on('shell:reveal', (_e, p: string) => shell.openPath(p))
  ipcMain.on('shell:openExternal', (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
  })
  ipcMain.on('notify:show', (_e, title: string, body: string, key: string) => {
    if (!Notification.isSupported()) return
    const n = new Notification({ title, body })
    n.on('click', () => {
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      win.webContents.send('session:focus', key)
    })
    n.show()
  })

  ipcMain.handle('pty:start', (_e, o: StartPtyOptions) => ptys.start(o))
  ipcMain.on('pty:write', (_e, key: string, data: string) => ptys.write(key, data))
  ipcMain.on('pty:resize', (_e, key: string, c: number, r: number) => ptys.resize(key, c, r))
  ipcMain.handle('pty:kill', (_e, key: string) => ptys.kill(key))
}

app.whenReady().then(() => {
  // Replace the default menu: its Ctrl+R (reload) / Ctrl+W shortcuts clash with CLI keys.
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
    )
  } else {
    Menu.setApplicationMenu(null)
  }
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  ptys.killAll()
  if (process.platform !== 'darwin') app.quit()
})
app.on('before-quit', () => ptys.killAll())
