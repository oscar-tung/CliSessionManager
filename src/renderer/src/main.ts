import '@xterm/xterm/css/xterm.css'
import './style.css'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import type { Api, ProviderId, SessionInfo } from '../../shared/types'

declare global {
  interface Window {
    api: Api
  }
}
const api = window.api

// ---------------------------------------------------------------- state
interface Pending {
  key: string
  provider: ProviderId
  cwd: string
  createdAt: number
  /** ids that existed when this pending session started (agy id detection) */
  knownIds?: Set<string>
}
interface TermEntry {
  key: string
  provider: ProviderId
  term: Terminal
  fit: FitAddon
  el: HTMLDivElement
  running: boolean
  /** real session id once known */
  sessionId?: string
  cwd?: string
  newSessionId?: string
  /** background activity & notification state */
  startedAt: number
  attention: boolean
  bgBytes: number
  idleTimer?: ReturnType<typeof setTimeout>
  lastNotifiedAt: number
  lastCols: number
  lastRows: number
}

type GroupMode = 'project' | 'time'

let provider: ProviderId = (localStorage.getItem('provider') as ProviderId) || 'claude'
let groupMode: GroupMode = (localStorage.getItem('groupMode') as GroupMode) || 'project'
let notifyEnabled: boolean = localStorage.getItem('notifyEnabled') !== '0'
let selectMode = false
const selectedIds = new Set<string>()

const sessions: Record<ProviderId, SessionInfo[]> = { claude: [], agy: [], codex: [] }
const loaded: Record<ProviderId, boolean> = { claude: false, agy: false, codex: false }
const pending: Pending[] = []
const terms = new Map<string, TermEntry>()
/** session id -> terminal key (when they differ, e.g. a new agy session) */
const alias = new Map<string, string>()
const collapsed = new Set<string>(JSON.parse(localStorage.getItem('collapsed') || '[]'))
let activeKey: string | null = null
let filter = ''
let renameTarget: SessionInfo | null = null

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const listEl = $('list')
const statusEl = $('status')
const termsEl = $('terms')
const dropOverlayEl = $('drop-overlay')

// ---------------------------------------------------------------- helpers
function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}
function basename(p: string) {
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}
function shortPath(p: string) {
  const h = api.homeDir
  return p.toLowerCase().startsWith(h.toLowerCase()) ? '~' + p.slice(h.length) : p
}
function normalizePath(p: string) {
  return p.replace(/[\\/]+$/, '')
}
function isHomeDir(cwd: string) {
  const a = normalizePath(cwd)
  const b = normalizePath(api.homeDir)
  return api.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}
/** Claude Desktop / CLI throwaway workspaces and OS temp folders. */
function isScratch(cwd?: string) {
  if (!cwd) return false
  if (/[\\/]scratch-workspaces[\\/]/i.test(cwd)) return true
  if (/[\\/]AppData[\\/]Local[\\/]Temp(?:[\\/]|$)/i.test(cwd)) return true
  if (/^\/(?:private\/)?(?:tmp|var\/folders)(?:\/|$)/i.test(cwd)) return true
  return /^scratch(?:pad)?(?:[-_]|$)/i.test(basename(cwd))
}
/** Strip `/.claude/worktrees/<name>` so worktree sessions group with their parent repo. */
function projectRoot(cwd: string) {
  const m = cwd.match(/^(.*?)[\\/]\.claude[\\/]worktrees(?:[\\/].*)?$/i)
  return m && m[1] ? normalizePath(m[1]) : normalizePath(cwd)
}
function projectLabel(cwd?: string) {
  if (!cwd || isScratch(cwd)) return '無資料夾 / 暫存'
  const root = projectRoot(cwd)
  return isHomeDir(root) ? '~ (家目錄)' : basename(root)
}
const NO_FOLDER = '\u0000no-folder'
const PINNED_GROUP = '\u0000pinned'

function relTime(ms: number) {
  const s = (Date.now() - ms) / 1000
  if (s < 60) return '剛剛'
  if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`
  if (s < 86400) return `${Math.floor(s / 3600)} 小時前`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} 天前`
  return new Date(ms).toLocaleDateString('zh-TW')
}
function fmtSize(b?: number) {
  if (b === undefined) return ''
  if (b < 1024) return `${b} B`
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(0)} KB`
  return `${(b / 1024 ** 2).toFixed(1)} MB`
}
function dateBucket(ms: number) {
  const d = new Date(ms)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diff = (today.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000
  if (diff <= 0) return '今天'
  if (diff === 1) return '昨天'
  if (diff < 7) return '過去 7 天'
  if (diff < 30) return '過去 30 天'
  return '更早'
}
function setStatus(msg: string, error = false) {
  statusEl.textContent = msg
  statusEl.classList.toggle('error', error)
}
function termKeyFor(s: SessionInfo) {
  return alias.get(s.id) ?? s.id
}
function providerName(p: ProviderId) {
  return p === 'claude' ? 'Claude Code' : p === 'agy' ? 'Antigravity' : 'Codex'
}
function findSession(key: string): SessionInfo | undefined {
  const t = terms.get(key)
  const id = t?.sessionId ?? key
  return (
    sessions.claude.find((s) => s.id === id) ??
    sessions.agy.find((s) => s.id === id) ??
    sessions.codex.find((s) => s.id === id)
  )
}
function resumeCommand(s: SessionInfo) {
  const cmd =
    s.provider === 'claude'
      ? `claude --resume ${s.id}`
      : s.provider === 'agy'
        ? `agy --conversation ${s.id}`
        : `codex resume ${s.id}`
  if (!s.cwd) return cmd
  return api.platform === 'win32' ? `cd /d "${s.cwd}" && ${cmd}` : `cd '${s.cwd}' && ${cmd}`
}
function quotePath(p: string) {
  if (api.platform === 'win32') {
    return /[\s&()[\]{}^=;!'+,`]/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p
  }
  return /[\s'"\\$`!*?()[\]{};&|<>]/.test(p) ? `'${p.replace(/'/g, "'\\''")}'` : p
}
/** Strip OSC/CSI escape sequences so we can measure real visible text output & detect genuine BEL. */
function inspectPtyChunk(data: string): { hasBell: boolean; visibleLen: number } {
  const noOsc = data.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
  const hasBell = noOsc.includes('\x07')
  const plain = noOsc
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
  return { hasBell, visibleLen: plain.length }
}

// ---------------------------------------------------------------- data
async function refresh(p: ProviderId = provider, quiet = false) {
  if (!quiet) setStatus('載入中…')
  try {
    const list = await api.listSessions(p)
    sessions[p] = list
    loaded[p] = true
    reconcilePending(p)
    if (p === provider) render()
    setStatus(`${list.length} 個 session · 更新於 ${new Date().toLocaleTimeString('zh-TW')}`)
  } catch (e: any) {
    setStatus(`載入失敗：${e?.message ?? e}`, true)
  }
}

/** Map pending (new) sessions to real sessions once they show up in the list. */
function reconcilePending(p: ProviderId) {
  const ids = new Set(sessions[p].map((s) => s.id))
  for (let i = pending.length - 1; i >= 0; i--) {
    const pe = pending[i]
    if (pe.provider !== p) continue
    const t = terms.get(pe.key)
    if (p === 'claude') {
      if (ids.has(pe.key)) {
        if (t) t.sessionId = pe.key
        pending.splice(i, 1)
      }
    } else if (pe.knownIds) {
      const fresh = sessions[p].find((s) => !pe.knownIds!.has(s.id) && s.updatedAt >= pe.createdAt - 60000)
      if (fresh && !alias.has(fresh.id)) {
        alias.set(fresh.id, pe.key)
        if (t) t.sessionId = fresh.id
        if (!fresh.cwd) {
          fresh.cwd = pe.cwd
          api.rememberCwd(p, fresh.id, pe.cwd)
        }
        pending.splice(i, 1)
      }
    }
  }
}

// ---------------------------------------------------------------- filtered list
function visibleSessions(): SessionInfo[] {
  const q = filter.toLowerCase()
  return sessions[provider].filter(
    (s) =>
      !q ||
      s.title.toLowerCase().includes(q) ||
      (s.originalTitle ?? '').toLowerCase().includes(q) ||
      (s.cwd ?? '').toLowerCase().includes(q) ||
      s.id.includes(q)
  )
}

// ---------------------------------------------------------------- render list
function render() {
  document.body.classList.toggle('agy', provider === 'agy')
  document.body.classList.toggle('codex', provider === 'codex')
  document.querySelectorAll<HTMLButtonElement>('.tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.provider === provider)
  })
  const viewSwitch = $('view-switch')
  viewSwitch.hidden = provider === 'agy'
  viewSwitch.querySelectorAll<HTMLButtonElement>('.vs-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === groupMode)
  })
  const notifyBtn = $('btn-notify')
  notifyBtn.classList.toggle('muted', !notifyEnabled)
  notifyBtn.title = notifyEnabled ? '桌面通知：開啟（點一下靜音）' : '桌面通知：已靜音（點一下開啟）'

  const batchBar = $('batch-bar')
  batchBar.hidden = !selectMode
  if (selectMode) {
    $('batch-count').textContent = `已選 ${selectedIds.size} 個`
    ;($('btn-batch-delete') as HTMLButtonElement).disabled = selectedIds.size === 0
  }

  const items = visibleSessions()
  const pinnedItems = items.filter((s) => s.pinned)
  const restItems = items.filter((s) => !s.pinned)
  const useTimeGroups = provider === 'agy' || groupMode === 'time'

  const groups = new Map<string, { label: string; title: string; items: SessionInfo[] }>()
  if (pinnedItems.length) {
    groups.set(PINNED_GROUP, { label: '📌 已釘選', title: '', items: pinnedItems })
  }
  for (const s of restItems) {
    let gk: string, label: string, title: string
    if (!useTimeGroups) {
      if (!s.cwd || isScratch(s.cwd)) {
        gk = NO_FOLDER
        label = '無資料夾 / 暫存'
        title = '未指定資料夾、Claude Desktop 暫存工作區或系統 Temp 目錄的對話'
      } else {
        const root = projectRoot(s.cwd)
        gk = api.platform === 'win32' ? root.toLowerCase() : root
        label = isHomeDir(root) ? '~ (家目錄)' : basename(root)
        title = root
      }
    } else {
      gk = label = dateBucket(s.updatedAt)
      title = ''
    }
    if (!groups.has(gk)) groups.set(gk, { label, title, items: [] })
    groups.get(gk)!.items.push(s)
  }
  // keep the "no folder" group at the bottom in project view
  const noFolder = groups.get(NO_FOLDER)
  if (noFolder) {
    groups.delete(NO_FOLDER)
    groups.set(NO_FOLDER, noFolder)
  }

  let html = ''
  const myPending = pending.filter((p) => p.provider === provider)
  if (myPending.length) {
    html += `<div class="group"><div class="group-h"><span class="caret">▾</span>新 session</div>`
    for (const p of myPending) {
      const t = terms.get(p.key)
      html += `<div class="item pending ${t?.running ? 'running' : ''} ${t?.attention ? 'attention' : ''} ${activeKey === p.key ? 'active' : ''}" data-key="${esc(p.key)}" data-pending="1">
        <span class="dot"></span>
        <div class="body"><div class="title">新對話（尚未儲存）</div><div class="meta">${esc(shortPath(p.cwd))}</div></div>
        <button class="del" data-action="close" title="關閉">✕</button></div>`
    }
    html += `</div>`
  }

  for (const [gk, g] of groups) {
    const gid = `${provider}:${useTimeGroups ? 't' : 'p'}:${gk}`
    html += `<div class="group ${collapsed.has(gid) ? 'collapsed' : ''}" data-gid="${esc(gid)}">
      <div class="group-h" title="${esc(g.title)}"><span class="caret">▾</span>${esc(g.label)}<span class="count">${g.items.length}</span></div>`
    for (const s of g.items) {
      const key = termKeyFor(s)
      const t = terms.get(key)
      const parts: string[] = []
      if (provider !== 'agy' && (useTimeGroups || s.pinned)) parts.push(projectLabel(s.cwd))
      parts.push(relTime(s.updatedAt))
      if (s.sizeBytes !== undefined) parts.push(fmtSize(s.sizeBytes))
      if (provider === 'agy' && s.status && s.status !== 'idle') parts.push(s.status)
      const meta = parts.join(' · ')
      const checked = selectedIds.has(s.id)
      const lead = selectMode
        ? `<input class="chk" type="checkbox" ${checked ? 'checked' : ''} />`
        : `<span class="dot"></span>`
      const trail = selectMode ? '' : `<button class="del" data-action="delete" title="刪除">🗑</button>`
      html += `<div class="item ${t?.running ? 'running' : ''} ${t?.attention ? 'attention' : ''} ${activeKey === key ? 'active' : ''}" data-key="${esc(key)}" data-id="${esc(s.id)}" title="${esc(s.title)}\n${esc(s.cwd ?? '')}\n${esc(s.id)}">
        ${lead}
        <div class="body"><div class="title">${esc(s.title)}</div><div class="meta">${esc(meta)}</div></div>
        ${trail}</div>`
    }
    html += `</div>`
  }

  if (!html) {
    html = `<div class="group-h" style="cursor:default">${
      loaded[provider] ? (filter ? '沒有符合的 session' : '目前沒有 session') : '載入中…'
    }</div>`
  }
  listEl.innerHTML = html
  renderHeader()
}

function renderHeader() {
  const header = $('header')
  const empty = $('empty')
  const t = activeKey ? terms.get(activeKey) : undefined
  if (!t) {
    header.hidden = true
    empty.hidden = false
    return
  }
  header.hidden = false
  empty.hidden = true
  const s = findSession(t.key)
  const name = providerName(t.provider)
  $('h-title').textContent = s?.title ?? '新對話'
  $('h-sub').textContent = [name, t.cwd ? shortPath(t.cwd) : '', s?.id ?? '', t.running ? '執行中' : '已結束']
    .filter(Boolean)
    .join(' · ')
  const pinBtn = $('btn-pin') as HTMLButtonElement
  const renameBtn = $('btn-rename') as HTMLButtonElement
  const delBtn = $('btn-delete') as HTMLButtonElement
  pinBtn.hidden = !s
  renameBtn.hidden = !s
  delBtn.hidden = !s
  if (s) {
    pinBtn.classList.toggle('active', Boolean(s.pinned))
    pinBtn.title = s.pinned ? '取消釘選' : '釘選到最上方'
  }
}

// ---------------------------------------------------------------- pin / rename / batch clean
async function togglePin(s: SessionInfo) {
  const next = !s.pinned
  s.pinned = next
  await api.updateMeta(s.provider, s.id, { pinned: next })
  render()
}

function openRenameModal(s: SessionInfo) {
  renameTarget = s
  const input = $('rename-input') as HTMLInputElement
  input.value = s.title
  $('rename-modal').hidden = false
  requestAnimationFrame(() => {
    input.focus()
    input.select()
  })
}

function closeRenameModal() {
  renameTarget = null
  $('rename-modal').hidden = true
}

async function saveRename(reset = false) {
  if (!renameTarget) return
  const s = renameTarget
  const input = $('rename-input') as HTMLInputElement
  const next = reset ? '' : input.value.trim()
  await api.updateMeta(s.provider, s.id, { title: next })
  if (next) {
    if (!s.originalTitle) s.originalTitle = s.title
    s.title = next
  } else if (s.originalTitle) {
    s.title = s.originalTitle
  }
  closeRenameModal()
  render()
  if (reset) refresh(s.provider, true)
}

function exitSelectMode() {
  selectMode = false
  selectedIds.clear()
  render()
}

function openCleanModal() {
  const list = sessions[provider].filter((s) => !s.pinned)
  const now = Date.now()
  const day = 86400 * 1000

  const presets: { label: string; items: SessionInfo[] }[] = [
    { label: '清理 7 天前的 session', items: list.filter((s) => s.updatedAt < now - 7 * day) },
    { label: '清理 30 天前的 session', items: list.filter((s) => s.updatedAt < now - 30 * day) }
  ]

  const container = $('clean-options')
  container.innerHTML = ''
  for (const p of presets) {
    const bytes = p.items.reduce((acc, s) => acc + (s.sizeBytes ?? 0), 0)
    const btn = document.createElement('button')
    btn.className = 'clean-opt'
    btn.disabled = p.items.length === 0
    btn.innerHTML = `<span>${esc(p.label)}</span><span class="badge">${p.items.length} 個${
      bytes > 0 ? ' · ' + fmtSize(bytes) : ''
    }</span>`
    btn.addEventListener('click', async () => {
      $('clean-modal').hidden = true
      await batchDeleteSessions(p.items, p.label)
    })
    container.appendChild(btn)
  }
  $('clean-modal').hidden = false
}

async function batchDeleteSessions(targets: SessionInfo[], label: string) {
  if (targets.length === 0) return
  const bytes = targets.reduce((acc, s) => acc + (s.sizeBytes ?? 0), 0)
  const ok = await api.confirm(
    `確定要刪除這 ${targets.length} 個 session？`,
    `${label}${bytes > 0 ? `（約 ${fmtSize(bytes)}）` : ''}\n\n此動作無法復原。`
  )
  if (!ok) return
  const p = targets[0].provider
  for (const s of targets) await closeTerm(termKeyFor(s))
  setStatus(`正在刪除 ${targets.length} 個 session…`)
  const ids = targets.map((s) => s.id)
  const { deleted, failed } = await api.deleteSessions(p, ids)
  const idSet = new Set(ids)
  sessions[p] = sessions[p].filter((s) => !idSet.has(s.id))
  exitSelectMode()
  setStatus(failed > 0 ? `已刪除 ${deleted} 個，失敗 ${failed} 個` : `已刪除 ${deleted} 個 session`, failed > 0)
  refresh(p, true)
}

// ---------------------------------------------------------------- notifications & background status
function clearAttention(t?: TermEntry) {
  if (!t) return
  if (t.idleTimer) {
    clearTimeout(t.idleTimer)
    t.idleTimer = undefined
  }
  t.bgBytes = 0
  if (t.attention) {
    t.attention = false
    render()
  }
}

function markAttention(t: TermEntry, reason: string) {
  if (t.idleTimer) {
    clearTimeout(t.idleTimer)
    t.idleTimer = undefined
  }
  t.bgBytes = 0
  if (!t.attention) {
    t.attention = true
    render()
  }
  const now = Date.now()
  if (notifyEnabled && now - t.lastNotifiedAt > 8000) {
    t.lastNotifiedAt = now
    const s = findSession(t.key)
    const label = s?.title ?? '新對話'
    const prov = providerName(t.provider)
    api.notify(`${prov} · ${label}`, reason, t.key)
  }
}

// ---------------------------------------------------------------- terminals
function createTerm(key: string, prov: ProviderId, cwd?: string): TermEntry {
  const el = document.createElement('div')
  el.className = 'term'
  termsEl.appendChild(el)
  const term = new Terminal({
    fontFamily:
      "'Cascadia Mono', 'Cascadia Code', 'SF Mono', Menlo, Consolas, 'Ubuntu Mono', 'DejaVu Sans Mono', 'Sarasa Mono TC', 'Noto Sans Mono CJK TC', 'PingFang TC', 'Microsoft JhengHei', 'Noto Sans CJK TC', monospace",
    fontSize: 13,
    lineHeight: 1.2,
    cursorStyle: 'bar',
    cursorWidth: 2,
    cursorBlink: false,
    cursorInactiveStyle: 'none',
    scrollback: 10000,
    allowProposedApi: true,
    ...(api.platform === 'win32'
      ? { windowsPty: { backend: 'conpty' as const, buildNumber: api.windowsBuild || undefined } }
      : {}),
    theme: {
      background: '#1e1e1e',
      foreground: '#e6e6e6',
      cursor: '#a8a8a8',
      selectionBackground: '#264f78'
    }
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(
    new WebLinksAddon((event, uri) => {
      const mod = api.platform === 'darwin' ? event.metaKey : event.ctrlKey
      if (mod) api.openExternal(uri)
    })
  )
  term.open(el)

  const entry: TermEntry = {
    key,
    provider: prov,
    term,
    fit,
    el,
    running: false,
    cwd,
    startedAt: 0,
    attention: false,
    bgBytes: 0,
    lastNotifiedAt: 0,
    lastCols: 0,
    lastRows: 0
  }

  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== 'keydown') return true
    const mod = api.platform === 'darwin' ? ev.metaKey : ev.ctrlKey
    if (mod && ev.key.toLowerCase() === 'c' && term.hasSelection() && api.platform !== 'darwin') {
      api.copyText(term.getSelection())
      term.clearSelection()
      return false
    }
    if (api.platform !== 'darwin' && ev.ctrlKey && ev.key.toLowerCase() === 'v') return false
    return true
  })
  term.onData((d) => {
    clearAttention(entry)
    if (entry.running) api.ptyWrite(key, d)
    else if (d === '\r') startPty(entry)
  })
  terms.set(key, entry)
  return entry
}

async function startPty(t: TermEntry) {
  t.fit.fit()
  t.lastCols = t.term.cols
  t.lastRows = t.term.rows
  const s = t.sessionId ? findSession(t.key) : undefined
  const resumeId = t.sessionId && (s || t.provider !== 'claude') ? t.sessionId : undefined
  t.running = true
  t.startedAt = Date.now()
  clearAttention(t)
  try {
    await api.ptyStart({
      key: t.key,
      provider: t.provider,
      resumeId,
      newSessionId: resumeId ? undefined : t.newSessionId,
      cwd: t.cwd,
      cols: t.term.cols,
      rows: t.term.rows
    })
  } catch (e: any) {
    t.running = false
    t.term.writeln(`\r\n\x1b[31m無法啟動：${e?.message ?? e}\x1b[0m`)
  }
  render()
}

function syncTermSize(t: TermEntry) {
  t.fit.fit()
  if (t.term.cols !== t.lastCols || t.term.rows !== t.lastRows) {
    t.lastCols = t.term.cols
    t.lastRows = t.term.rows
    api.ptyResize(t.key, t.term.cols, t.term.rows)
  }
}

function show(key: string) {
  activeKey = key
  for (const t of terms.values()) t.el.classList.toggle('visible', t.key === key)
  const t = terms.get(key)
  if (t) {
    clearAttention(t)
    requestAnimationFrame(() => {
      syncTermSize(t)
      t.term.focus()
    })
  }
  render()
}

function openSession(s: SessionInfo) {
  const key = termKeyFor(s)
  let t = terms.get(key)
  if (!t) {
    t = createTerm(key, s.provider, s.cwd)
    t.sessionId = s.id
    show(key)
    startPty(t)
  } else show(key)
}

function startNewSession(cwd: string, rememberLast: boolean) {
  if (rememberLast) localStorage.setItem(`lastCwd:${provider}`, cwd)
  const id = crypto.randomUUID()
  const key = provider === 'claude' ? id : `new-${id}`
  const pe: Pending = { key, provider, cwd, createdAt: Date.now() }
  if (provider !== 'claude') pe.knownIds = new Set(sessions[provider].map((s) => s.id))
  pending.unshift(pe)
  const t = createTerm(key, provider, cwd)
  if (provider === 'claude') t.newSessionId = id
  show(key)
  startPty(t)
}

function newSession() {
  $('new-modal').hidden = false
  requestAnimationFrame(() => ($('new-no-folder') as HTMLButtonElement).focus())
}

async function closeTerm(key: string) {
  const t = terms.get(key)
  if (t) {
    clearAttention(t)
    await api.ptyKill(key)
    t.term.dispose()
    t.el.remove()
    terms.delete(key)
  }
  const pi = pending.findIndex((p) => p.key === key)
  if (pi >= 0) pending.splice(pi, 1)
  for (const [id, k] of alias) if (k === key) alias.delete(id)
  if (activeKey === key) activeKey = null
  render()
}

async function deleteSession(s: SessionInfo) {
  const ok = await api.confirm(`確定要刪除這個 session？`, `${s.title}\n\n${s.id}\n\n此動作無法復原。`)
  if (!ok) return
  await closeTerm(termKeyFor(s))
  setStatus('刪除中…')
  try {
    await api.deleteSession(s.provider, s.id)
    sessions[s.provider] = sessions[s.provider].filter((x) => x.id !== s.id)
    render()
    setStatus('已刪除')
  } catch (e: any) {
    setStatus(`刪除失敗：${e?.message ?? e}`, true)
  }
  refresh(s.provider, true)
}

// ---------------------------------------------------------------- events
api.onPtyData((key, data) => {
  const t = terms.get(key)
  if (!t) return
  t.term.write(data)

  const isBg = key !== activeKey || !document.hasFocus()
  if (!isBg) {
    if (t.attention) clearAttention(t)
    return
  }
  // ignore initial resume burst right after spawning
  if (Date.now() - t.startedAt < 3000) return

  const { hasBell, visibleLen } = inspectPtyChunk(data)
  if (hasBell) {
    markAttention(t, '等待你的回應')
    return
  }
  if (visibleLen > 0) {
    t.bgBytes += visibleLen
    if (t.idleTimer) clearTimeout(t.idleTimer)
    t.idleTimer = setTimeout(() => {
      if (t.running && t.bgBytes >= 24 && (t.key !== activeKey || !document.hasFocus())) {
        markAttention(t, '已有新回覆或等待輸入')
      }
    }, 2500)
  }
})

api.onPtyExit((key, code) => {
  const t = terms.get(key)
  if (!t) return
  t.running = false
  if (t.idleTimer) {
    clearTimeout(t.idleTimer)
    t.idleTimer = undefined
  }
  t.term.writeln(`\r\n\x1b[90m[程序已結束，代碼 ${code}] 按 Enter 重新啟動\x1b[0m`)
  render()
  refresh(t.provider, true)
})

api.onFocusSession((key) => {
  const t = terms.get(key)
  if (!t) return
  if (t.provider !== provider) {
    provider = t.provider
    localStorage.setItem('provider', provider)
  }
  show(key)
})

// drag & drop files onto terminal to paste their paths
let dragDepth = 0
termsEl.addEventListener('dragenter', (ev) => {
  if (!activeKey || !ev.dataTransfer?.types.includes('Files')) return
  ev.preventDefault()
  dragDepth++
  dropOverlayEl.hidden = false
})
termsEl.addEventListener('dragover', (ev) => {
  if (!activeKey || !ev.dataTransfer?.types.includes('Files')) return
  ev.preventDefault()
  ev.dataTransfer.dropEffect = 'copy'
})
termsEl.addEventListener('dragleave', () => {
  if (dragDepth > 0) dragDepth--
  if (dragDepth === 0) dropOverlayEl.hidden = true
})
termsEl.addEventListener('drop', (ev) => {
  dragDepth = 0
  dropOverlayEl.hidden = true
  const t = activeKey ? terms.get(activeKey) : undefined
  if (!t || !t.running || !ev.dataTransfer?.files.length) return
  ev.preventDefault()
  const paths: string[] = []
  for (const f of Array.from(ev.dataTransfer.files)) {
    const p = api.getPathForFile(f)
    if (p) paths.push(quotePath(p))
  }
  if (paths.length) {
    api.ptyWrite(t.key, paths.join(' ') + ' ')
    t.term.focus()
  }
})

listEl.addEventListener('click', (ev) => {
  const target = ev.target as HTMLElement
  const gh = target.closest('.group-h')
  if (gh) {
    const g = gh.parentElement as HTMLElement
    const gid = g.dataset.gid
    if (!gid) return
    g.classList.toggle('collapsed')
    if (g.classList.contains('collapsed')) collapsed.add(gid)
    else collapsed.delete(gid)
    localStorage.setItem('collapsed', JSON.stringify([...collapsed]))
    return
  }
  const item = target.closest<HTMLElement>('.item')
  if (!item) return
  const key = item.dataset.key!
  const action = target.closest<HTMLElement>('[data-action]')?.dataset.action
  if (item.dataset.pending) {
    if (action === 'close') closeTerm(key)
    else show(key)
    return
  }
  const id = item.dataset.id!
  if (selectMode) {
    if (selectedIds.has(id)) selectedIds.delete(id)
    else selectedIds.add(id)
    render()
    return
  }
  const s = sessions[provider].find((x) => x.id === id)
  if (!s) return
  if (action === 'delete') deleteSession(s)
  else openSession(s)
})

listEl.addEventListener('contextmenu', async (ev) => {
  const item = (ev.target as HTMLElement).closest<HTMLElement>('.item')
  if (!item || item.dataset.pending || selectMode) return
  ev.preventDefault()
  const s = sessions[provider].find((x) => x.id === item.dataset.id)
  if (!s) return
  const action = await api.sessionMenu({ pinned: Boolean(s.pinned) })
  if (action === 'open') openSession(s)
  else if (action === 'pin') togglePin(s)
  else if (action === 'rename') openRenameModal(s)
  else if (action === 'copy-command') {
    api.copyText(resumeCommand(s))
    setStatus('已複製 resume 指令')
  } else if (action === 'reveal') {
    if (s.cwd) api.revealFolder(s.cwd)
    else setStatus('不知道這個 session 的工作目錄', true)
  } else if (action === 'delete') deleteSession(s)
})

$('tabs').addEventListener('click', (ev) => {
  const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('.tab')
  if (!b) return
  provider = b.dataset.provider as ProviderId
  localStorage.setItem('provider', provider)
  selectMode = false
  selectedIds.clear()
  render()
  refresh()
})

$('view-switch').addEventListener('click', (ev) => {
  const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('.vs-btn')
  if (!b) return
  groupMode = b.dataset.mode as GroupMode
  localStorage.setItem('groupMode', groupMode)
  render()
})

$('btn-new').addEventListener('click', newSession)
$('btn-clean').addEventListener('click', openCleanModal)
$('btn-notify').addEventListener('click', () => {
  notifyEnabled = !notifyEnabled
  localStorage.setItem('notifyEnabled', notifyEnabled ? '1' : '0')
  render()
  setStatus(notifyEnabled ? '已開啟桌面通知' : '已靜音桌面通知')
})
$('btn-refresh').addEventListener('click', () => refresh())
$('search').addEventListener('input', (ev) => {
  filter = (ev.target as HTMLInputElement).value
  render()
})

// batch bar actions
$('btn-select-all').addEventListener('click', () => {
  const vis = visibleSessions()
  const allSelected = vis.length > 0 && vis.every((s) => selectedIds.has(s.id))
  if (allSelected) selectedIds.clear()
  else for (const s of vis) selectedIds.add(s.id)
  render()
})
$('btn-batch-delete').addEventListener('click', () => {
  const targets = sessions[provider].filter((s) => selectedIds.has(s.id))
  batchDeleteSessions(targets, '手動勾選的 session')
})
$('btn-batch-cancel').addEventListener('click', exitSelectMode)

// header actions
$('btn-pin').addEventListener('click', () => {
  const s = activeKey ? findSession(activeKey) : undefined
  if (s) togglePin(s)
})
$('btn-rename').addEventListener('click', () => {
  const s = activeKey ? findSession(activeKey) : undefined
  if (s) openRenameModal(s)
})
$('btn-restart').addEventListener('click', async () => {
  const t = activeKey ? terms.get(activeKey) : undefined
  if (!t) return
  await api.ptyKill(t.key)
  t.term.reset()
  startPty(t)
})
$('btn-close').addEventListener('click', () => activeKey && closeTerm(activeKey))
$('btn-delete').addEventListener('click', () => {
  const s = activeKey ? findSession(activeKey) : undefined
  if (s) deleteSession(s)
})

// new session modal events
$('new-no-folder').addEventListener('click', async () => {
  $('new-modal').hidden = true
  const cwd = await api.ensureScratchDir()
  startNewSession(cwd, false)
})
$('new-pick-folder').addEventListener('click', async () => {
  $('new-modal').hidden = true
  const last = localStorage.getItem(`lastCwd:${provider}`) || api.homeDir
  const cwd = await api.pickFolder(last)
  if (cwd) startNewSession(cwd, true)
})
$('new-cancel').addEventListener('click', () => ($('new-modal').hidden = true))
$('new-modal').addEventListener('click', (ev) => {
  if (ev.target === $('new-modal')) $('new-modal').hidden = true
})

// rename modal events
$('rename-save').addEventListener('click', () => saveRename(false))
$('rename-reset').addEventListener('click', () => saveRename(true))
$('rename-cancel').addEventListener('click', closeRenameModal)
$('rename-modal').addEventListener('click', (ev) => {
  if (ev.target === $('rename-modal')) closeRenameModal()
})
$('rename-input').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') saveRename(false)
  else if (ev.key === 'Escape') closeRenameModal()
})

// clean modal events
$('clean-select-mode').addEventListener('click', () => {
  $('clean-modal').hidden = true
  selectMode = true
  selectedIds.clear()
  render()
})
$('clean-close').addEventListener('click', () => ($('clean-modal').hidden = true))
$('clean-modal').addEventListener('click', (ev) => {
  if (ev.target === $('clean-modal')) $('clean-modal').hidden = true
})

window.addEventListener('keydown', (ev) => {
  const mod = api.platform === 'darwin' ? ev.metaKey : ev.ctrlKey
  if (mod && ev.key.toLowerCase() === 'n') {
    ev.preventDefault()
    newSession()
  } else if (ev.key === 'Escape') {
    if (!$('new-modal').hidden) $('new-modal').hidden = true
    else if (!$('rename-modal').hidden) closeRenameModal()
    else if (!$('clean-modal').hidden) $('clean-modal').hidden = true
    else if (selectMode) exitSelectMode()
  }
})

// keep the visible terminal fitted smoothly (rAF fit + debounced PTY resize)
let resizeRaf = 0
let resizeTimer: ReturnType<typeof setTimeout> | undefined
function scheduleResize(immediate = false) {
  const t = activeKey ? terms.get(activeKey) : undefined
  if (!t) return
  if (immediate) {
    if (resizeTimer) {
      clearTimeout(resizeTimer)
      resizeTimer = undefined
    }
    syncTermSize(t)
    return
  }
  if (!resizeRaf) {
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0
      const cur = activeKey ? terms.get(activeKey) : undefined
      if (cur) cur.fit.fit()
    })
  }
  if (resizeTimer) clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => {
    resizeTimer = undefined
    const cur = activeKey ? terms.get(activeKey) : undefined
    if (cur) syncTermSize(cur)
  }, 100)
}
new ResizeObserver(() => scheduleResize(false)).observe(termsEl)

// sidebar resizer
{
  const resizer = $('resizer')
  const saved = localStorage.getItem('sideW')
  if (saved) document.documentElement.style.setProperty('--side-w', saved)
  resizer.addEventListener('mousedown', (e) => {
    e.preventDefault()
    resizer.classList.add('dragging')
    document.body.classList.add('resizing')
    const move = (m: MouseEvent) => {
      const w = `${Math.min(560, Math.max(240, m.clientX))}px`
      document.documentElement.style.setProperty('--side-w', w)
      localStorage.setItem('sideW', w)
    }
    const up = () => {
      resizer.classList.remove('dragging')
      document.body.classList.remove('resizing')
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      scheduleResize(true)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  })
}

// auto refresh: on focus and periodically
window.addEventListener('focus', () => {
  if (activeKey) clearAttention(terms.get(activeKey))
  refresh(provider, true)
})
setInterval(() => {
  if (document.hasFocus()) refresh(provider, true)
}, 15000)
// relative times
setInterval(render, 60000)

render()
refresh()
