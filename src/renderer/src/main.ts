import './style.css'
import { Marked } from 'marked'
import type {
  Api,
  ChatMessage,
  CliStatus,
  McpServerInfo,
  ModelOption,
  OrchestratorSelection,
  PermissionRequestPayload,
  PickerChoice,
  PickerKind,
  PluginInfo,
  ProviderCapabilities,
  ProviderId,
  SessionInfo,
  SlashSkill,
  StreamEvent,
  ToolCallItem,
  UsageInfo
} from '../../shared/types'

declare global {
  interface Window {
    api: Api
  }
}
const api = window.api

// ---------------------------------------------------------------- safe Markdown renderer
function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const md = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ text }) {
      return esc(text)
    },
    link({ href, title, text }) {
      const safeHref = href && /^(https?:|mailto:)/i.test(href) ? esc(href) : '#'
      const t = title ? ` title="${esc(title)}"` : ''
      return `<a href="${safeHref}" data-ext="1"${t}>${text}</a>`
    },
    code({ text, lang }) {
      const language = (lang || '').trim().split(/\s+/)[0] || 'text'
      return `<div class="code-block"><div class="code-head"><span>${esc(language)}</span><button class="copy-code-btn" type="button">複製</button></div><pre><code>${esc(
        text
      )}</code></pre></div>`
    }
  }
})

function renderMarkdown(src: string): string {
  if (!src.trim()) return ''
  try {
    return md.parse(src) as string
  } catch {
    return `<p>${esc(src)}</p>`
  }
}

// ---------------------------------------------------------------- state
interface ChatViewState {
  key: string
  provider: ProviderId
  sessionId?: string
  newSessionId?: string
  cwd?: string
  title: string
  messages: ChatMessage[]
  loaded: boolean
  running: boolean
  attention: boolean
  draft: string
  skills: SlashSkill[]
  skillsLoaded: boolean
  /** Per-conversation overrides set via dropdown or `/model`, `/mode`, `/effort` */
  model: string
  mode: string
  effort: string
  orchestrator?: OrchestratorSelection
  pendingPerm?: PermissionRequestPayload
}

interface SlashCandidate {
  insert: string
  submitDirectly?: boolean
  name: string
  argsHint?: string
  tag: string
  isCommand?: boolean
  description?: string
}

type GroupMode = 'project' | 'time'

const DEFAULT_FONT_SIZE = 15
let provider: ProviderId = (localStorage.getItem('provider') as ProviderId) || 'claude'
let groupMode: GroupMode = (localStorage.getItem('groupMode') as GroupMode) || 'project'
let notifyEnabled: boolean = localStorage.getItem('notifyEnabled') !== '0'
let chatFontSize: number = Math.min(
  22,
  Math.max(12, parseInt(localStorage.getItem('chatFontSize') || String(DEFAULT_FONT_SIZE), 10) || DEFAULT_FONT_SIZE)
)
document.documentElement.style.setProperty('--chat-fs', `${chatFontSize}px`)

let selectMode = false
const selectedIds = new Set<string>()

const ALL_PROVIDERS: ProviderId[] = ['claude', 'agy', 'codex', 'opencode']
const cliStatuses: Partial<Record<ProviderId, CliStatus>> = {}
const capabilities: Partial<Record<ProviderId, ProviderCapabilities>> = {}
const sessions: Record<ProviderId, SessionInfo[]> = { claude: [], agy: [], codex: [], opencode: [] }
const loaded: Record<ProviderId, boolean> = { claude: false, agy: false, codex: false, opencode: false }
const chats = new Map<string, ChatViewState>()
/** Remember each provider's active chat so switching tabs always shows that AI's own chat & models! */
const activeKeyByProvider: Record<ProviderId, string | null> = {
  claude: null,
  agy: null,
  codex: null,
  opencode: null
}
const alias = new Map<string, string>()
const collapsed = new Set<string>(JSON.parse(localStorage.getItem('collapsed') || '[]'))

let activeKey: string | null = null
let filter = ''
let renameTarget: SessionInfo | null = null
let slashItems: SlashCandidate[] = []
let slashIndex = 0

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const listEl = $('list')
const statusEl = $('status')
const chatPaneEl = $('chat-pane')
const messagesEl = $('messages')
const composerInput = $('composer-input') as HTMLTextAreaElement
const slashMenuEl = $('slash-menu')
const cliDrawerEl = $('cli-drawer')
const cliToastEl = $('cli-toast')
const dropOverlayEl = $('drop-overlay')
const selModel = $('sel-model') as HTMLSelectElement
const selEffort = $('sel-effort') as HTMLSelectElement
const orchPill = $('orch-pill') as HTMLButtonElement
const modePill = $('mode-pill') as HTMLSpanElement

const ICON_STOP =
  '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="1.5"/></svg>'
const ICON_TRASH =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5h11M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M12 4.5l-.6 8.2a1.2 1.2 0 0 1-1.2 1.1H5.8a1.2 1.2 0 0 1-1.2-1.1L4 4.5"/></svg>'
const ICON_CLOSE =
  '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>'

const NO_FOLDER = '\u0000no-folder'
const PINNED_GROUP = '\u0000pinned'

// ---------------------------------------------------------------- helpers
function providerName(p: ProviderId) {
  return p === 'claude' ? 'Claude Code' : p === 'agy' ? 'Antigravity' : p === 'opencode' ? 'OpenCode' : 'Codex'
}
function isInstalled(p: ProviderId): boolean {
  return cliStatuses[p]?.installed !== false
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
function isScratch(cwd?: string) {
  if (!cwd) return false
  if (/[\\/]scratch-workspaces[\\/]/i.test(cwd)) return true
  if (/[\\/]AppData[\\/]Local[\\/]Temp(?:[\\/]|$)/i.test(cwd)) return true
  if (/^\/(?:private\/)?(?:tmp|var\/folders)(?:\/|$)/i.test(cwd)) return true
  return /^scratch(?:pad)?(?:[-_]|$)/i.test(basename(cwd))
}
function projectRoot(cwd: string) {
  const m = cwd.match(/^(.*?)[\\/]\.claude[\\/]worktrees(?:[\\/].*)?$/i)
  return m && m[1] ? normalizePath(m[1]) : normalizePath(cwd)
}
function projectLabel(cwd?: string) {
  if (!cwd || isScratch(cwd)) return '無資料夾 / 暫存'
  const root = projectRoot(cwd)
  return isHomeDir(root) ? '~ (家目錄)' : basename(root)
}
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
function chatKeyFor(s: SessionInfo) {
  return alias.get(s.id) ?? s.id
}
function findSession(key: string): SessionInfo | undefined {
  const c = chats.get(key)
  const id = c?.sessionId ?? key
  return (
    sessions.claude.find((s) => s.id === id) ??
    sessions.agy.find((s) => s.id === id) ??
    sessions.codex.find((s) => s.id === id) ??
    sessions.opencode.find((s) => s.id === id)
  )
}
function resumeCommand(s: SessionInfo) {
  const cmd =
    s.provider === 'claude'
      ? `claude --resume ${s.id}`
      : s.provider === 'agy'
        ? `agy --conversation ${s.id}`
        : s.provider === 'opencode'
          ? `opencode -s ${s.id}`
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
function setChatFontSize(next: number) {
  const clamped = Math.min(22, Math.max(12, next))
  if (clamped === chatFontSize) return
  chatFontSize = clamped
  localStorage.setItem('chatFontSize', String(chatFontSize))
  document.documentElement.style.setProperty('--chat-fs', `${chatFontSize}px`)
  autoGrowComposer()
  setStatus(`對話字體：${chatFontSize}px`)
}

function defaultModeFor(p: ProviderId): string {
  return capabilities[p]?.defaultMode || (p === 'codex' ? 'full-auto' : p === 'opencode' ? 'build' : 'auto')
}

// ---------------------------------------------------------------- CLI detection, capabilities & session loading
async function ensureCapabilities(p: ProviderId, force = false): Promise<ProviderCapabilities> {
  if (!capabilities[p] || force) {
    capabilities[p] = await api.getCapabilities(p)
  }
  return capabilities[p]!
}

async function detectClis(force = false) {
  try {
    const [res] = await Promise.all([
      api.checkClis(force),
      ensureCapabilities('claude', force),
      ensureCapabilities('agy', force),
      ensureCapabilities('codex', force)
    ])
    Object.assign(cliStatuses, res)
    renderSidebar()
    renderHeaderAndComposerState()
  } catch {
    /* ignore */
  }
}

async function refresh(p: ProviderId = provider, quiet = false) {
  if (!cliStatuses[p] || !capabilities[p]) await detectClis(false)
  const st = cliStatuses[p]
  if (st && !st.installed) {
    try {
      sessions[p] = await api.listSessions(p)
    } catch {
      sessions[p] = []
    }
    loaded[p] = true
    if (p === provider) {
      renderSidebar()
      setStatus(`${providerName(p)} 尚未安裝`)
    }
    return
  }

  if (!quiet) setStatus('載入中…')
  try {
    const list = await api.listSessions(p)
    sessions[p] = list
    loaded[p] = true
    if (p === provider) renderSidebar()
    setStatus(`${list.length} 個 session · 更新於 ${new Date().toLocaleTimeString('zh-TW')}`)
  } catch (e: any) {
    loaded[p] = true
    if (p === provider) renderSidebar()
    setStatus(`載入失敗：${e?.message ?? e}`, true)
  }
}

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

const psTriggerEl = $('ps-trigger') as HTMLButtonElement
const psDotEl = $('ps-dot')
const psLabelEl = $('ps-label')
const psMetaEl = $('ps-meta')
const psMenuEl = $('ps-menu')

function renderProviderMenu() {
  psMenuEl.innerHTML = ALL_PROVIDERS.map((p) => {
    const st = cliStatuses[p]
    const installedFlag = !st || st.installed
    const activeCls = p === provider ? ' active' : ''
    const uninstCls = !installedFlag ? ' uninstalled' : ''
    const statusText = st
      ? st.installed
        ? st.version
          ? st.version.split(/\s+/)[0]
          : '已安裝'
        : '未安裝'
      : ''
    return `<button type="button" class="ps-option${activeCls}${uninstCls}" data-provider="${p}" role="option" aria-selected="${p === provider}">
      <span class="ps-dot" data-provider="${p}"></span>
      <span class="ps-opt-name">${esc(providerName(p))}</span>
      <span class="ps-opt-status">${esc(statusText)}</span>
      <span class="ps-check">${p === provider ? '✓' : ''}</span>
    </button>`
  }).join('')
}

function closeProviderMenu() {
  if (psMenuEl.hidden) return
  psMenuEl.hidden = true
  psTriggerEl.classList.remove('open')
  psTriggerEl.setAttribute('aria-expanded', 'false')
}

function selectProvider(nextProv: ProviderId) {
  closeProviderMenu()
  if (nextProv === provider) return
  if (activeKey) {
    const prev = chats.get(activeKey)
    if (prev) prev.draft = composerInput.value
  }
  provider = nextProv
  localStorage.setItem('provider', provider)
  selectMode = false
  selectedIds.clear()
  // Switch right pane to this provider's own active chat (or empty state) so models & chat always match!
  const restored = activeKeyByProvider[provider]
  void showChat(restored && chats.has(restored) ? restored : null)
  void refresh()
}

// ---------------------------------------------------------------- sidebar rendering
function renderSidebar() {
  document.body.classList.toggle('agy', provider === 'agy')
  document.body.classList.toggle('codex', provider === 'codex')
  document.body.classList.toggle('opencode', provider === 'opencode')

  const curSt = cliStatuses[provider]
  psDotEl.dataset.provider = provider
  psLabelEl.textContent = providerName(provider)
  if (curSt && !curSt.installed) {
    psMetaEl.textContent = '未安裝'
    psMetaEl.classList.add('uninstalled')
  } else {
    psMetaEl.textContent = curSt?.version ? curSt.version.split(/\s+/)[0] : ''
    psMetaEl.classList.remove('uninstalled')
  }
  psTriggerEl.title = curSt
    ? curSt.installed
      ? `${providerName(provider)} (${curSt.version || '已安裝'}) — 點擊切換 AI`
      : `${providerName(provider)}（未安裝）— 點擊切換 AI`
    : '點擊切換 AI'
  if (!psMenuEl.hidden) renderProviderMenu()

  const installed = isInstalled(provider)
  const newBtn = $('btn-new') as HTMLButtonElement
  newBtn.disabled = !installed
  newBtn.title = installed ? '開新 session (Ctrl+N)' : `尚未安裝 ${providerName(provider)}`

  const viewSwitch = $('view-switch')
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

  let html = ''

  if (cliStatuses[provider] && !installed) {
    const hint = cliStatuses[provider]!.installHint
    html += `<div class="not-installed-card">
      <div class="ni-title">尚未安裝 ${esc(providerName(provider))}</div>
      <div class="ni-desc">此電腦目前未偵測到 <b>${esc(provider)}</b> 指令。安裝完成後按右上角「⟳」即可開始使用：</div>
      <code>${esc(hint)}</code>
      <div class="ni-actions">
        <button class="btn sm" data-ni="copy">複製指令</button>
        <button class="btn sm" data-ni="recheck">重新檢測</button>
      </div>
    </div>`
  }

  const pendingChats = [...chats.values()].filter((c) => c.provider === provider && !c.sessionId)
  if (pendingChats.length) {
    html += `<div class="group"><div class="group-h"><span class="caret">▾</span>新 session</div>`
    for (const c of pendingChats) {
      html += `<div class="item pending ${c.running ? 'running' : ''} ${c.attention ? 'attention' : ''} ${
        activeKey === c.key ? 'active' : ''
      }" data-key="${esc(c.key)}" data-pending="1">
        <span class="dot"></span>
        <div class="body"><div class="title">${esc(c.title)}</div><div class="meta">${esc(
          c.cwd ? shortPath(c.cwd) : ''
        )}</div></div>
        <div class="actions"><button class="stop" data-action="discard" title="關閉新對話">${ICON_CLOSE}</button></div></div>`
    }
    html += `</div>`
  }

  const items = visibleSessions()
  const pinnedItems = items.filter((s) => s.pinned)
  const restItems = items.filter((s) => !s.pinned)
  const useTimeGroups = groupMode === 'time'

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
        title = '未指定資料夾、暫存工作區或未記錄目錄的對話'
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
  const noFolder = groups.get(NO_FOLDER)
  if (noFolder) {
    groups.delete(NO_FOLDER)
    groups.set(NO_FOLDER, noFolder)
  }

  for (const [gk, g] of groups) {
    const gid = `${provider}:${useTimeGroups ? 't' : 'p'}:${gk}`
    html += `<div class="group ${collapsed.has(gid) ? 'collapsed' : ''}" data-gid="${esc(gid)}">
      <div class="group-h" title="${esc(g.title)}"><span class="caret">▾</span>${esc(g.label)}<span class="count">${
        g.items.length
      }</span></div>`
    for (const s of g.items) {
      const key = chatKeyFor(s)
      const c = chats.get(key)
      const parts: string[] = []
      if ((useTimeGroups || s.pinned) && s.cwd) parts.push(projectLabel(s.cwd))
      parts.push(relTime(s.updatedAt))
      if (s.sizeBytes !== undefined) parts.push(fmtSize(s.sizeBytes))
      const meta = parts.join(' · ')
      const checked = selectedIds.has(s.id)
      const lead = selectMode
        ? `<input class="chk" type="checkbox" ${checked ? 'checked' : ''} />`
        : `<span class="dot"></span>`
      const stopBtn =
        !selectMode && c?.running
          ? `<button class="stop" data-action="stop" title="停止生成">${ICON_STOP}</button>`
          : ''
      const trail = selectMode
        ? ''
        : `<div class="actions">${stopBtn}<button class="del" data-action="delete" title="刪除">${ICON_TRASH}</button></div>`
      html += `<div class="item ${c?.running ? 'running' : ''} ${c?.attention ? 'attention' : ''} ${
        activeKey === key ? 'active' : ''
      }" data-key="${esc(key)}" data-id="${esc(s.id)}" title="${esc(s.title)}\n${esc(s.cwd ?? '')}\n${esc(s.id)}">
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
  renderHeaderAndComposerState()
}

// ---------------------------------------------------------------- dynamic model & effort selects
function findCurrentModelOption(cap: ProviderCapabilities | undefined, modelValue: string): ModelOption | undefined {
  if (!cap) return undefined
  if (modelValue) {
    return cap.models.find((m) => m.id === modelValue || m.name.toLowerCase() === modelValue.toLowerCase())
  }
  if (cap.defaultModel) {
    return cap.models.find(
      (m) =>
        m.id === cap.defaultModel ||
        m.name.toLowerCase() === cap.defaultModel!.toLowerCase() ||
        m.id.includes(cap.defaultModel!.toLowerCase())
    )
  }
  return cap.models[0]
}

function defaultOrchEffort(efforts?: string[]): string {
  if (!efforts || efforts.length === 0) return ''
  return efforts.includes('high') ? 'high' : efforts[efforts.length - 1]
}

function resolveOrchSelection(
  cap: ProviderCapabilities | undefined,
  saved?: OrchestratorSelection
): OrchestratorSelection {
  const oc = cap?.orchestrator
  if (!oc) return { plannerModel: '', plannerEffort: '', executorModel: '', executorEffort: '' }
  const pm = oc.planners.find((m) => m.id === saved?.plannerModel) ?? oc.planners.find((m) => m.id === oc.defaults.plannerModel) ?? oc.planners[0]
  const em = oc.executors.find((m) => m.id === saved?.executorModel) ?? oc.executors.find((m) => m.id === oc.defaults.executorModel) ?? oc.executors[0]
  const pEff =
    saved?.plannerEffort && pm?.efforts?.includes(saved.plannerEffort)
      ? saved.plannerEffort
      : pm?.efforts?.includes(oc.defaults.plannerEffort)
        ? oc.defaults.plannerEffort
        : defaultOrchEffort(pm?.efforts)
  const eEff =
    saved?.executorEffort && em?.efforts?.includes(saved.executorEffort)
      ? saved.executorEffort
      : em?.efforts?.includes(oc.defaults.executorEffort)
        ? oc.defaults.executorEffort
        : defaultOrchEffort(em?.efforts)
  return {
    plannerModel: pm?.id ?? '',
    plannerEffort: pEff,
    executorModel: em?.id ?? '',
    executorEffort: eEff
  }
}

function shortModelName(cap: ProviderCapabilities | undefined, id: string): string {
  const name = cap?.models.find((m) => m.id === id)?.name || id
  return name.replace(/^(?:Gemini 4|Claude)\s+/i, '')
}

function formatOrchSpec(modelId: string, effort: string): string {
  return effort ? `${modelId}-${effort}` : modelId
}

function formatOrchSummary(
  cap: ProviderCapabilities | undefined,
  sel: OrchestratorSelection,
  compact: boolean
): string {
  if (compact) {
    const p = `${shortModelName(cap, sel.plannerModel)}${sel.plannerEffort ? ` (${sel.plannerEffort})` : ''}`
    const e = `${shortModelName(cap, sel.executorModel)}${sel.executorEffort ? ` (${sel.executorEffort})` : ''}`
    return `Plan: ${p} · Exec: ${e}`
  }
  const pName = cap?.models.find((m) => m.id === sel.plannerModel)?.name || sel.plannerModel
  const eName = cap?.models.find((m) => m.id === sel.executorModel)?.name || sel.executorModel
  return `Planner: ${pName}${sel.plannerEffort ? ` [${sel.plannerEffort}]` : ''} · Executor: ${eName}${
    sel.executorEffort ? ` [${sel.executorEffort}]` : ''
  }`
}

function isOrchestratorActive(c: ChatViewState): boolean {
  const cap = capabilities[c.provider]
  if (c.provider !== 'agy' || !cap?.orchestrator) return false
  return c.model === 'orchestrator' || (!c.model && cap.defaultModel === 'Orchestrator')
}

function syncComposerControls(c: ChatViewState) {
  const cap = capabilities[c.provider]
  const defModelText = cap?.defaultModel ? `預設 (${cap.defaultModel})` : '模型：CLI 預設'
  const models = cap?.models ?? []

  let modelOptsHtml = `<option value="">${esc(defModelText)}</option>`
  const hasCustomModel = c.model && !models.some((m) => m.id === c.model)
  if (hasCustomModel) {
    modelOptsHtml += `<option value="${esc(c.model)}">${esc(c.model)}</option>`
  }
  for (const m of models) {
    modelOptsHtml += `<option value="${esc(m.id)}">${esc(m.name)}</option>`
  }
  selModel.innerHTML = modelOptsHtml
  selModel.value = c.model

  if (isOrchestratorActive(c)) {
    selEffort.hidden = true
    c.orchestrator = resolveOrchSelection(cap, c.orchestrator)
    orchPill.hidden = false
    orchPill.textContent = formatOrchSummary(cap, c.orchestrator, true)
  } else {
    orchPill.hidden = true
    // Populate effort strictly according to what the currently selected model supports!
    const activeModel = findCurrentModelOption(cap, c.model)
    const supportedEfforts = activeModel?.efforts
    if (!supportedEfforts || supportedEfforts.length === 0) {
      selEffort.hidden = true
    } else {
      selEffort.hidden = false
      const defEff = activeModel?.defaultEffort || cap?.defaultEffort
      let effHtml = `<option value="">${esc(defEff ? `思考：預設 (${defEff})` : '思考：預設')}</option>`
      for (const e of supportedEfforts) {
        effHtml += `<option value="${esc(e)}">思考：${esc(e)}</option>`
      }
      selEffort.innerHTML = effHtml
      selEffort.value = supportedEfforts.includes(c.effort) ? c.effort : ''
    }
  }

  // Show subtle mode pill only when mode differs from default (or click to open `/mode`)
  const defMode = defaultModeFor(c.provider)
  if (c.mode && c.mode !== defMode) {
    modePill.hidden = false
    modePill.textContent = `mode: ${c.mode}`
  } else {
    modePill.hidden = true
  }
}

function renderHeaderAndComposerState() {
  const header = $('header')
  const empty = $('empty')
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!c) {
    header.hidden = true
    chatPaneEl.hidden = true
    empty.hidden = false
    return
  }
  header.hidden = false
  chatPaneEl.hidden = false
  empty.hidden = true

  syncComposerControls(c)

  const s = findSession(c.key)
  const title = s?.title ?? c.title
  $('h-title').textContent = title
  $('h-sub').textContent = [
    providerName(c.provider),
    c.cwd ? shortPath(c.cwd) : '',
    s?.id ?? c.sessionId ?? '新對話',
    `mode: ${c.mode || defaultModeFor(c.provider)}`,
    c.running ? '執行中…' : ''
  ]
    .filter(Boolean)
    .join(' · ')

  const pinBtn = $('btn-pin') as HTMLButtonElement
  const renameBtn = $('btn-rename') as HTMLButtonElement
  const delBtn = $('btn-delete') as HTMLButtonElement
  const termBtn = $('btn-terminal') as HTMLButtonElement
  pinBtn.hidden = !s
  renameBtn.hidden = !s
  delBtn.hidden = !s
  termBtn.disabled = !isInstalled(c.provider)
  if (s) {
    pinBtn.classList.toggle('active', Boolean(s.pinned))
    pinBtn.title = s.pinned ? '取消釘選' : '釘選到最上方'
  }

  const installed = isInstalled(c.provider)
  composerInput.disabled = !installed
  composerInput.placeholder = installed
    ? '輸入訊息，或輸入 / 執行指令與 Skill（如 /model、/mode、/effort、/compact）…'
    : `尚未安裝 ${providerName(c.provider)}，目前僅供瀏覽歷史紀錄`

  const sendBtn = $('btn-send') as HTMLButtonElement
  const stopBtn = $('btn-stop') as HTMLButtonElement
  stopBtn.hidden = !c.running
  sendBtn.hidden = c.running
  sendBtn.disabled = !installed
  renderPermissionCard(c)
}

const permCardEl = $('perm-card')

function renderPermissionCard(c: ChatViewState | undefined) {
  const req = c?.pendingPerm
  if (!c || !req) {
    permCardEl.hidden = true
    permCardEl.innerHTML = ''
    return
  }
  permCardEl.hidden = false
  const btnsHtml = req.options
    .map((opt) => {
      const cls =
        opt.kind === 'allow_once'
          ? 'allow'
          : opt.kind === 'allow_always'
            ? 'always'
            : 'deny'
      return `<button type="button" class="perm-btn ${cls}" data-opt-id="${esc(opt.optionId)}">${esc(opt.name)}</button>`
    })
    .join('')
  permCardEl.innerHTML = `
    <div class="perm-head">
      <span class="perm-badge">${esc(req.toolName)}</span>
      <span class="perm-title">${esc(req.title)}</span>
    </div>
    ${req.detail ? `<pre class="perm-detail">${esc(req.detail)}</pre>` : ''}
    <div class="perm-btns">
      ${btnsHtml}
      <span class="perm-hint">Y / Enter 允許 · N / Esc 拒絕</span>
    </div>
  `
}

permCardEl.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.perm-btn')
  if (!btn || !activeKey) return
  const c = chats.get(activeKey)
  const req = c?.pendingPerm
  const optId = btn.dataset.optId
  if (!c || !req || !optId) return
  c.pendingPerm = undefined
  renderPermissionCard(c)
  void api.replyPermission(c.key, req.requestId, optId)
})

function handlePermissionShortcut(ev: KeyboardEvent): boolean {
  if (!$('confirm-modal').hidden) return false
  if (!activeKey) return false
  const c = chats.get(activeKey)
  const req = c?.pendingPerm
  if (!c || !req) return false
  if (ev.isComposing || ev.keyCode === 229) return false
  const inComposer = ev.target === composerInput
  if (inComposer && composerInput.value.trim() !== '') return false

  let targetKind: 'allow' | 'deny' | null = null
  if (ev.key === 'y' || ev.key === 'Y' || (ev.key === 'Enter' && !ev.shiftKey)) {
    targetKind = 'allow'
  } else if (ev.key === 'n' || ev.key === 'N' || ev.key === 'Escape') {
    targetKind = 'deny'
  }
  if (!targetKind) return false

  const opt =
    targetKind === 'allow'
      ? req.options.find((o) => o.kind === 'allow_once') || req.options.find((o) => o.kind === 'allow_always')
      : req.options.find((o) => o.kind === 'reject_once') || req.options.find((o) => o.kind === 'reject_always')
  if (!opt) return false

  ev.preventDefault()
  c.pendingPerm = undefined
  renderPermissionCard(c)
  void api.replyPermission(c.key, req.requestId, opt.optionId)
  return true
}

document.addEventListener('keydown', (ev) => {
  if (ev.defaultPrevented) return
  const target = ev.target as HTMLElement | null
  if (target && target !== composerInput && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
    return
  }
  handlePermissionShortcut(ev)
})

// ---------------------------------------------------------------- CLI-style messages rendering
function renderMessages(scrollToBottom = false) {
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!c) return

  if (!c.loaded) {
    messagesEl.innerHTML = `<div class="cli-stream"><div class="chat-empty-hint">載入對話紀錄中…</div></div>`
    return
  }
  if (c.messages.length === 0) {
    messagesEl.innerHTML = `<div class="cli-stream"><div class="chat-empty-hint">❯ 輸入訊息開始對話，或輸入 / 查看指令與 Skills（/model · /mode · /effort · /compact）</div></div>`
    return
  }

  let html = `<div class="cli-stream">`
  for (const m of c.messages) {
    if (m.role === 'user') {
      html += `<div class="cli-user"><span class="prompt-glyph">❯</span><div class="prompt-text">${esc(
        m.text
      )}</div></div>`
    } else if (m.role === 'system') {
      html += renderSystemRow(m)
    } else {
      html += `<div class="cli-assistant" data-mid="${esc(m.id)}">${renderAssistantInner(m)}</div>`
    }
  }
  html += `</div>`

  const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 90
  messagesEl.innerHTML = html
  if (scrollToBottom || nearBottom) {
    messagesEl.scrollTop = messagesEl.scrollHeight
  }
}

function renderOrchFieldOpts(
  fieldIdx: number,
  options: { value: string; label: string }[],
  selectedVal: string
): string {
  return options
    .map((opt) => {
      const sel = opt.value === selectedVal
      return `<button type="button" class="orch-opt ${sel ? 'selected' : ''}" data-orch-field="${fieldIdx}" data-orch-val="${esc(
        opt.value
      )}">${sel ? `[${esc(opt.label)}]` : esc(opt.label)}</button>`
    })
    .join('')
}

function renderSystemRow(m: ChatMessage): string {
  return `<div class="cli-system ${m.isError ? 'is-err' : ''}" data-mid="${esc(m.id)}">
    <div class="cli-system-line"><span class="elbow">⎿</span><span>${esc(m.text)}</span></div></div>`
}

function summarizeTools(tools: ToolCallItem[]): { text: string; errCount: number } {
  let read = 0
  let search = 0
  let edit = 0
  let cmd = 0
  let other = 0
  let errCount = 0
  for (const t of tools) {
    if (t.status === 'error') errCount++
    if (/^(read_file|view_file|read|list_dir|ls|notebookread)$/i.test(t.name)) read++
    else if (/^(grep_search|grep|glob|find_by_name|search_web|websearch|webfetch|read_url_content)$/i.test(t.name)) search++
    else if (/^(edit_file|write_file|replace_file_content|multi_replace_file_content|edit|write|notebookedit|file_change)$/i.test(t.name)) edit++
    else if (/^(run_command|bash|command_execution|send_command_input|command_status)$/i.test(t.name)) cmd++
    else other++
  }
  const parts: string[] = []
  if (read) parts.push(`讀取 ${read} 個檔案`)
  if (search) parts.push(`搜尋 ${search} 次`)
  if (edit) parts.push(`編輯 ${edit} 個檔案`)
  if (cmd) parts.push(`執行 ${cmd} 次指令`)
  if (other) parts.push(`其他操作 ${other} 次`)
  return { text: parts.join('、') || `執行 ${tools.length} 項操作`, errCount }
}

function renderToolLine(t: ToolCallItem): string {
  const argText = t.summary ? `(${t.summary})` : ''
  return `<div class="cli-tool-line ${t.status}" title="${esc(t.name + argText)}">
    <span class="t-bullet">●</span>
    <span class="t-call"><span class="t-fn">${esc(t.name)}</span><span class="t-arg">${esc(argText)}</span></span>
  </div>`
}

function renderToolsSummaryGroup(tools: ToolCallItem[]): string {
  const { text, errCount } = summarizeTools(tools)
  return `<details class="cli-tools-group"><summary><span class="tg-dot ${errCount ? 'err' : ''}">●</span><span>${esc(
    text
  )}</span><span class="tg-meta">（共 ${tools.length} 步${
    errCount ? ` · ${errCount} 失敗` : ''
  }，點擊展開）</span></summary><div class="cli-tools-list">${tools.map(renderToolLine).join('')}</div></details>`
}

function renderAssistantInner(m: ChatMessage): string {
  let out = ''
  if (m.thinking) {
    const lineCount = m.thinking.split('\n').length
    out += `<details class="cli-thought"><summary>✻ Thought (${lineCount} lines, click to expand)</summary><div class="thought-body">${esc(
      m.thinking
    )}</div></details>`
  }
  if (m.tools && m.tools.length > 0) {
    if (m.streaming) {
      const completed = m.tools.filter((t) => t.status !== 'running')
      const active = m.tools.filter((t) => t.status === 'running')
      if (completed.length > 0) out += renderToolsSummaryGroup(completed)
      if (active.length > 0) out += `<div class="cli-tools-list">${active.map(renderToolLine).join('')}</div>`
    } else if (m.tools.length === 1) {
      out += `<div class="cli-tools-list">${renderToolLine(m.tools[0])}</div>`
    } else {
      out += renderToolsSummaryGroup(m.tools)
    }
  }
  if (m.text) {
    out += `<div class="cli-response-row"><span class="r-bullet">●</span><div class="cli-response-body md-body">${renderMarkdown(
      m.text
    )}</div></div>`
  }
  if (m.streaming) {
    out += `<div class="streaming-indicator"><span class="pulse-dot"></span><span>Thinking…</span></div>`
  } else if (m.model) {
    out += `<div class="cli-turn-foot">${esc(m.model)}</div>`
  }
  return out
}

let streamRaf = 0
function scheduleUpdateStreamingMessage(chat: ChatViewState, msg: ChatMessage) {
  if (chat.key !== activeKey) return
  if (streamRaf) return
  streamRaf = requestAnimationFrame(() => {
    streamRaf = 0
    if (chat.key !== activeKey) return
    const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 100
    const el = messagesEl.querySelector<HTMLElement>(`.cli-assistant[data-mid="${CSS.escape(msg.id)}"]`)
    if (el) {
      el.innerHTML = renderAssistantInner(msg)
      if (nearBottom) messagesEl.scrollTop = messagesEl.scrollHeight
    } else {
      renderMessages(nearBottom)
    }
  })
}

// ---------------------------------------------------------------- chat lifecycle & local slash-command handler
function createChatState(
  key: string,
  p: ProviderId,
  opts: { sessionId?: string; newSessionId?: string; cwd?: string; title: string; loaded: boolean }
): ChatViewState {
  let savedOrch: OrchestratorSelection | undefined
  if (p === 'agy') {
    try {
      const raw = localStorage.getItem('opt:orch:agy')
      if (raw) savedOrch = JSON.parse(raw) as OrchestratorSelection
    } catch {
      /* ignore */
    }
  }
  return {
    key,
    provider: p,
    sessionId: opts.sessionId,
    newSessionId: opts.newSessionId,
    cwd: opts.cwd,
    title: opts.title,
    messages: [],
    loaded: opts.loaded,
    running: false,
    attention: false,
    draft: '',
    skills: [],
    skillsLoaded: false,
    model: localStorage.getItem(`opt:model:${p}`) || '',
    mode: localStorage.getItem(`opt:mode:${p}`) || defaultModeFor(p),
    effort: localStorage.getItem(`opt:effort:${p}`) || '',
    orchestrator: savedOrch
  }
}

async function ensureSkillsLoaded(c: ChatViewState) {
  if (c.skillsLoaded) return
  c.skillsLoaded = true
  try {
    c.skills = await api.listSkills(c.provider, c.cwd)
  } catch {
    c.skills = []
  }
}

async function showChat(key: string | null) {
  if (activeKey && activeKey !== key) {
    const prev = chats.get(activeKey)
    if (prev) prev.draft = composerInput.value
  }
  activeKey = key
  activeKeyByProvider[provider] = key
  closeDrawer()
  const c = key ? chats.get(key) : undefined
  if (!c) {
    hideSlashMenu()
    renderSidebar()
    return
  }
  if (c.attention) c.attention = false
  hideSlashMenu()
  composerInput.value = c.draft
  autoGrowComposer()
  renderSidebar()
  renderMessages(true)
  requestAnimationFrame(() => {
    if (!composerInput.disabled) composerInput.focus()
  })

  void ensureSkillsLoaded(c)

  if (!c.loaded && c.sessionId) {
    try {
      const res = await api.loadTranscript(c.provider, c.sessionId)
      if (!c.cwd && res.cwd) {
        c.cwd = res.cwd
        const s = findSession(c.key)
        if (s && !s.cwd) s.cwd = res.cwd
      }
      if (c.messages.length === 0) c.messages = res.messages
    } catch {
      /* empty */
    }
    c.loaded = true
    if (activeKey === key) {
      renderHeaderAndComposerState()
      renderMessages(true)
    }
  }
}

function openSession(s: SessionInfo) {
  const key = chatKeyFor(s)
  let c = chats.get(key)
  if (!c) {
    c = createChatState(key, s.provider, {
      sessionId: s.id,
      cwd: s.cwd,
      title: s.title,
      loaded: false
    })
    chats.set(key, c)
  } else {
    c.title = s.title
    if (s.cwd && !c.cwd) c.cwd = s.cwd
  }
  void showChat(key)
}

function startNewSession(cwd: string, rememberLast: boolean) {
  if (rememberLast) localStorage.setItem(`lastCwd:${provider}`, cwd)
  const id = crypto.randomUUID()
  const key = provider === 'claude' ? id : `new-${id}`
  const c = createChatState(key, provider, {
    newSessionId: provider === 'claude' ? id : undefined,
    cwd,
    title: '新對話',
    loaded: true
  })
  chats.set(key, c)
  void showChat(key)
}

function newSession() {
  if (!isInstalled(provider)) return
  $('new-modal').hidden = false
  requestAnimationFrame(() => ($('new-no-folder') as HTMLButtonElement).focus())
}

// ---------------------------------------------------------------- Docked CLI Drawer & Toast UX
interface DrawerAction {
  id: string
  label: string
  primary?: boolean
}

interface DrawerState {
  chatKey: string
  id: string
  kind: 'picker' | 'orchestrator' | 'info'
  pickerKind?: PickerKind
  title: string
  sub?: string
  choices?: PickerChoice[]
  index: number
  orchDraft?: OrchestratorSelection
  orchField?: 0 | 1 | 2 | 3
  servers?: McpServerInfo[]
  server?: McpServerInfo
  plugins?: PluginInfo[]
  plugin?: PluginInfo
  infoHtml?: string
  copyText?: string
  configPath?: string
  actions?: DrawerAction[]
  loading?: boolean
  openedAt?: number
}

let activeDrawer: DrawerState | null = null
let toastTimer: number | undefined

function showToast(text: string, isError = false) {
  if (toastTimer) window.clearTimeout(toastTimer)
  cliToastEl.textContent = text
  cliToastEl.classList.toggle('err', isError)
  cliToastEl.hidden = false
  setStatus(text, isError)
  toastTimer = window.setTimeout(() => {
    cliToastEl.hidden = true
  }, 2800)
}

function modelLabel(c: ChatViewState, val: string): string {
  const cap = capabilities[c.provider]
  if (!val) return cap?.defaultModel ? `Default (${cap.defaultModel})` : 'Default'
  return cap?.models.find((m) => m.id === val)?.name || val
}

function syncDrawerPillState() {
  const d = activeDrawer
  orchPill.classList.toggle('open', Boolean(d && (d.id === 'orchestrator' || d.id === 'model')))
  modePill.classList.toggle('open', Boolean(d && d.id === 'mode'))
}

function closeDrawer() {
  if (!activeDrawer) return
  activeDrawer = null
  cliDrawerEl.hidden = true
  cliDrawerEl.innerHTML = ''
  syncDrawerPillState()
}

function renderOrchConfigPanel(
  c: ChatViewState,
  draft: OrchestratorSelection,
  activeField: number,
  showConfirmBtn: boolean
): string {
  const cap = capabilities[c.provider]
  const oc = cap?.orchestrator
  if (!oc) return ''
  const pModel = oc.planners.find((x) => x.id === draft.plannerModel) ?? oc.planners[0]
  const eModel = oc.executors.find((x) => x.id === draft.executorModel) ?? oc.executors[0]
  const pEfforts = (pModel?.efforts ?? []).map((e) => ({ value: e, label: e }))
  const eEfforts = (eModel?.efforts ?? []).map((e) => ({ value: e, label: e }))

  return `<div class="cli-orch-panel">
    <div class="orch-line">
      <div class="orch-field ${activeField === 0 ? 'active' : ''}">
        <span class="orch-role">Planner:</span>
        ${renderOrchFieldOpts(
          0,
          oc.planners.map((pm) => ({ value: pm.id, label: shortModelName(cap, pm.id) })),
          draft.plannerModel
        )}
      </div>
      ${
        pEfforts.length
          ? `<div class="orch-field ${activeField === 1 ? 'active' : ''}">
              <span class="orch-effort-lbl">Effort:</span>
              ${renderOrchFieldOpts(1, pEfforts, draft.plannerEffort)}
            </div>`
          : ''
      }
    </div>
    <div class="orch-line">
      <div class="orch-field ${activeField === 2 ? 'active' : ''}">
        <span class="orch-role">Executor:</span>
        ${renderOrchFieldOpts(
          2,
          oc.executors.map((em) => ({ value: em.id, label: shortModelName(cap, em.id) })),
          draft.executorModel
        )}
      </div>
      ${
        eEfforts.length
          ? `<div class="orch-field ${activeField === 3 ? 'active' : ''}">
              <span class="orch-effort-lbl">Effort:</span>
              ${renderOrchFieldOpts(3, eEfforts, draft.executorEffort)}
            </div>`
          : ''
      }
    </div>
    ${showConfirmBtn ? `<div class="orch-actions"><button type="button" class="orch-confirm">確認 ↵</button></div>` : ''}
  </div>`
}

function renderDrawer() {
  const d = activeDrawer
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!d || !c || d.chatKey !== c.key) {
    closeDrawer()
    return
  }

  let bodyHtml = ''
  let footHint = 'Esc 關閉'

  if (d.loading) {
    bodyHtml = `<div style="padding:10px 4px;color:var(--muted)">載入中…</div>`
  } else if (d.kind === 'orchestrator' && d.orchDraft) {
    bodyHtml = renderOrchConfigPanel(c, d.orchDraft, d.orchField ?? 0, false)
    footHint = 'Tab 切換欄位 · ←→ 調整 · Enter 套用 · Esc 關閉'
  } else if (d.kind === 'picker' && d.choices) {
    const cap = capabilities[c.provider]
    const oc = cap?.orchestrator
    bodyHtml = d.choices
      .map((ch, i) => {
        const sel = i === d.index
        const isOrch = d.pickerKind === 'model' && ch.value === 'orchestrator' && Boolean(oc)
        if (isOrch && sel && oc) {
          const draft = d.orchDraft ?? resolveOrchSelection(cap, c.orchestrator)
          return `<div class="cli-menu-row sel has-orch" data-pick-idx="${i}">
            <div class="cli-menu-row-head">
              <span class="m-cursor">❯</span>
              <span class="m-num">${i + 1}.</span>
              <span class="m-label">${esc(ch.label)}</span>
              ${ch.active ? '<span class="m-check">✔</span>' : ''}
              ${ch.description ? `<span class="m-desc">${esc(ch.description)}</span>` : ''}
            </div>
            ${renderOrchConfigPanel(c, draft, d.orchField ?? 0, true)}
          </div>`
        }
        const desc = isOrch ? formatOrchSummary(cap, resolveOrchSelection(cap, c.orchestrator), true) : ch.description
        return `<div class="cli-menu-row ${sel ? 'sel' : ''}" data-pick-idx="${i}">
          <span class="m-cursor">${sel ? '❯' : ''}</span>
          <span class="m-num">${i + 1}.</span>
          <span class="m-label">${esc(ch.label)}</span>
          ${ch.active ? '<span class="m-check">✔</span>' : ''}
          ${desc ? `<span class="m-desc">${esc(desc)}</span>` : ''}
        </div>`
      })
      .join('')
    const activeChoice = d.choices[d.index]
    footHint =
      d.pickerKind === 'model' && activeChoice?.value === 'orchestrator' && oc
        ? '↑↓ 移動 · Tab 欄位 · ←→ 調整 · Enter 確認 · Esc 關閉'
        : `↑↓ 移動 · Enter 確認 · Esc ${d.pickerKind === 'mcp-action' || d.pickerKind === 'plugin-action' ? '返回' : '關閉'}`
  } else if (d.infoHtml) {
    bodyHtml = d.infoHtml
  }

  const actionsHtml = (d.actions ?? [])
    .map((a) => `<button type="button" class="drawer-btn ${a.primary ? 'primary' : ''}" data-drawer-act="${esc(a.id)}">${esc(a.label)}</button>`)
    .join('')

  cliDrawerEl.innerHTML = `<div class="drawer-head">
      <div class="drawer-head-text">
        <div class="drawer-title">${esc(d.title)}</div>
        ${d.sub ? `<div class="drawer-sub">${esc(d.sub)}</div>` : ''}
      </div>
      <button type="button" class="drawer-close" title="關閉 (Esc)">✕</button>
    </div>
    <div class="drawer-body">${bodyHtml}</div>
    <div class="drawer-foot">
      <span>${esc(footHint)}</span>
      ${actionsHtml ? `<div class="drawer-actions">${actionsHtml}</div>` : ''}
    </div>`

  cliDrawerEl.hidden = false
  syncDrawerPillState()
  requestAnimationFrame(() => {
    cliDrawerEl.querySelector('.cli-menu-row.sel')?.scrollIntoView({ block: 'nearest' })
  })
}

function setDrawer(state: DrawerState) {
  hideSlashMenu()
  activeDrawer = { ...state, openedAt: Date.now() }
  renderDrawer()
}

function updateDrawerSelection(idx: number) {
  const d = activeDrawer
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!d || !c || !d.choices) return
  const prev = d.choices[d.index]
  const next = d.choices[idx]
  d.index = idx
  if (d.pickerKind === 'model' && (prev?.value === 'orchestrator' || next?.value === 'orchestrator')) {
    renderDrawer()
    return
  }
  cliDrawerEl.querySelectorAll<HTMLElement>('.cli-menu-row').forEach((r) => {
    const sel = Number(r.dataset.pickIdx) === idx
    r.classList.toggle('sel', sel)
    const cur = r.querySelector('.m-cursor')
    if (cur) cur.textContent = sel ? '❯' : ''
  })
  cliDrawerEl.querySelector('.cli-menu-row.sel')?.scrollIntoView({ block: 'nearest' })
}

function updateOrchDraftField(c: ChatViewState, field: 0 | 1 | 2 | 3, val: string) {
  const d = activeDrawer
  const cap = capabilities[c.provider]
  const oc = cap?.orchestrator
  if (!d || !oc || !d.orchDraft) return
  const draft = d.orchDraft
  if (field === 0) {
    const pm = oc.planners.find((m) => m.id === val)
    if (!pm) return
    draft.plannerModel = pm.id
    if (!pm.efforts?.includes(draft.plannerEffort)) draft.plannerEffort = defaultOrchEffort(pm.efforts)
  } else if (field === 1) {
    draft.plannerEffort = val
  } else if (field === 2) {
    const em = oc.executors.find((m) => m.id === val)
    if (!em) return
    draft.executorModel = em.id
    if (!em.efforts?.includes(draft.executorEffort)) draft.executorEffort = defaultOrchEffort(em.efforts)
  } else if (field === 3) {
    draft.executorEffort = val
  }
  d.orchField = field
  renderDrawer()
}

function stepOrchField(c: ChatViewState, dir: 1 | -1) {
  const d = activeDrawer
  const cap = capabilities[c.provider]
  const oc = cap?.orchestrator
  if (!d || !oc || !d.orchDraft) return
  const draft = d.orchDraft
  const field = d.orchField ?? 0
  let list: string[] = []
  let cur = ''
  if (field === 0) {
    list = oc.planners.map((m) => m.id)
    cur = draft.plannerModel
  } else if (field === 1) {
    list = oc.planners.find((m) => m.id === draft.plannerModel)?.efforts ?? []
    cur = draft.plannerEffort
  } else if (field === 2) {
    list = oc.executors.map((m) => m.id)
    cur = draft.executorModel
  } else {
    list = oc.executors.find((m) => m.id === draft.executorModel)?.efforts ?? []
    cur = draft.executorEffort
  }
  if (list.length === 0) return
  const idx = list.indexOf(cur)
  const next = list[(Math.max(0, idx) + dir + list.length) % list.length]
  updateOrchDraftField(c, field, next)
}

function commitOrchestratorSelection(c: ChatViewState, draft: OrchestratorSelection) {
  const cap = capabilities[c.provider]!
  c.model = 'orchestrator'
  c.orchestrator = { ...draft }
  localStorage.setItem(`opt:model:${c.provider}`, 'orchestrator')
  localStorage.setItem('opt:orch:agy', JSON.stringify(c.orchestrator))
  closeDrawer()
  renderHeaderAndComposerState()
  showToast(`已切換 Orchestrator：${formatOrchSummary(cap, c.orchestrator, true)}`)
}

function cancelDrawer(c: ChatViewState) {
  const d = activeDrawer
  if (!d) return
  if (d.pickerKind === 'mcp-action' && d.servers) {
    showMcpServerPicker(c, d.servers)
    return
  }
  if (d.pickerKind === 'plugin-action' && d.plugins) {
    showPluginPicker(c, d.plugins)
    return
  }
  closeDrawer()
}

async function chooseDrawerChoice(c: ChatViewState, idx: number) {
  const d = activeDrawer
  if (!d || !d.choices) return
  const ch = d.choices[idx]
  if (!ch) return
  const val = ch.value

  if (d.pickerKind === 'model') {
    if (val === 'orchestrator' && capabilities[c.provider]?.orchestrator) {
      const cap = capabilities[c.provider]!
      commitOrchestratorSelection(c, d.orchDraft ? d.orchDraft : resolveOrchSelection(cap, c.orchestrator))
      return
    }
    c.model = val
    localStorage.setItem(`opt:model:${c.provider}`, val)
    closeDrawer()
    renderHeaderAndComposerState()
    showToast(`已切換模型：${modelLabel(c, val)}`)
    return
  }

  if (d.pickerKind === 'mode') {
    c.mode = val
    localStorage.setItem(`opt:mode:${c.provider}`, val)
    closeDrawer()
    renderHeaderAndComposerState()
    showToast(`已切換模式：${val}`)
    return
  }

  if (d.pickerKind === 'effort') {
    c.effort = val
    localStorage.setItem(`opt:effort:${c.provider}`, val)
    closeDrawer()
    renderHeaderAndComposerState()
    showToast(`已切換思考強度：${val || '預設'}`)
    return
  }

  if (d.pickerKind === 'mcp-server') {
    const server = d.servers?.find((s) => s.name === val)
    if (server) showMcpActionPicker(c, server, d.servers!)
    return
  }

  if (d.pickerKind === 'mcp-action' && d.server) {
    const server = d.server
    const servers = d.servers ?? []
    if (val === 'back') {
      showMcpServerPicker(c, servers)
      return
    }
    setDrawer({
      chatKey: c.key,
      id: 'mcp-result',
      kind: 'info',
      title: `MCP · ${server.name}`,
      sub: `執行 ${val} 中…`,
      loading: true,
      index: 0
    })
    const res = await api.mcpRun(c.provider, [val, server.name], c.cwd)
    const outText = res.output || (res.code === 0 ? 'Done' : 'Failed')
    setDrawer({
      chatKey: c.key,
      id: 'mcp-result',
      kind: 'info',
      title: `MCP · ${server.name} (${val})`,
      infoHtml: `<pre class="drawer-pre">${esc(outText)}</pre>`,
      copyText: outText,
      index: 0,
      actions: [
        { id: 'mcp-back', label: '← 返回 MCP 清單', primary: true },
        { id: 'copy', label: '複製輸出' }
      ]
    })
    return
  }

  if (d.pickerKind === 'plugin') {
    const plugin = d.plugins?.find((p) => p.name === val)
    if (plugin) showPluginActionPicker(c, plugin, d.plugins!)
    return
  }

  if (d.pickerKind === 'plugin-action' && d.plugin) {
    const plugin = d.plugin
    const plugins = d.plugins ?? []
    if (val === 'back') {
      showPluginPicker(c, plugins)
      return
    }
    setDrawer({
      chatKey: c.key,
      id: 'plugin-result',
      kind: 'info',
      title: `Plugin · ${plugin.name}`,
      sub: `執行 ${val} 中…`,
      loading: true,
      index: 0
    })
    const res = await api.runCliCommand(c.provider, ['plugin', val, plugin.name], c.cwd)
    const outText = res.output || (res.code === 0 ? 'Done' : 'Failed')
    setDrawer({
      chatKey: c.key,
      id: 'plugin-result',
      kind: 'info',
      title: `Plugin · ${plugin.name} (${val})`,
      infoHtml: `<pre class="drawer-pre">${esc(outText)}</pre>`,
      copyText: outText,
      index: 0,
      actions: [
        { id: 'plugins-back', label: '← 返回 Plugin 清單', primary: true },
        { id: 'copy', label: '複製輸出' }
      ]
    })
    return
  }

  if (d.pickerKind === 'skill') {
    closeDrawer()
    composerInput.value = `/${val} `
    c.draft = composerInput.value
    autoGrowComposer()
    composerInput.focus()
    return
  }

  if (d.pickerKind === 'help') {
    closeDrawer()
    void sendCurrentPrompt(`/${val}`)
  }
}

function mcpStatusGlyph(s: McpServerInfo) {
  if (s.status === 'connected' || s.status === 'enabled') return '✔'
  if (s.status === 'failed') return '✘'
  if (s.status === 'pending') return '⏸'
  if (s.status === 'disabled') return '○'
  return '△'
}

function showMcpServerPicker(c: ChatViewState, servers: McpServerInfo[]) {
  const choices: PickerChoice[] = servers.map((s) => ({
    kind: 'mcp-server',
    value: s.name,
    label: `${mcpStatusGlyph(s)} ${s.name}`,
    description: [s.statusText.replace(/^[✔✓✘✗⏸△⚠!]\s*/, ''), s.target].filter(Boolean).join(' · ')
  }))
  setDrawer({
    chatKey: c.key,
    id: 'mcp',
    kind: 'picker',
    pickerKind: 'mcp-server',
    title: 'Manage MCP servers',
    sub: `${servers.length} server${servers.length === 1 ? '' : 's'} · ${providerName(c.provider)}`,
    choices,
    servers,
    index: 0,
    actions: [{ id: 'mcp-refresh', label: '重新檢查' }]
  })
}

function showMcpActionPicker(c: ChatViewState, server: McpServerInfo, servers: McpServerInfo[]) {
  const p = c.provider
  const isRemote = server.type === 'http' || server.type === 'sse' || /^https?:/i.test(server.target)
  const actions: { value: string; label: string; description?: string }[] = []
  if (p !== 'agy') actions.push({ value: 'get', label: 'View details', description: '查看設定並重新檢查連線' })
  if (p === 'agy' || p === 'codex') {
    if (server.status === 'disabled') actions.push({ value: 'enable', label: 'Enable', description: '啟用' })
    else if (p === 'agy') actions.push({ value: 'disable', label: 'Disable', description: '停用' })
  }
  if (p !== 'agy' && (isRemote || server.name.startsWith('claude.ai'))) {
    actions.push({ value: 'login', label: 'Authenticate', description: '登入驗證（會開啟瀏覽器）' })
    actions.push({ value: 'logout', label: 'Clear authentication', description: '清除已儲存的驗證' })
  }
  actions.push({ value: 'remove', label: 'Remove', description: '移除此 MCP server' })
  actions.push({ value: 'back', label: 'Back', description: '回到清單' })
  setDrawer({
    chatKey: c.key,
    id: 'mcp',
    kind: 'picker',
    pickerKind: 'mcp-action',
    title: server.name,
    sub: [server.statusText || server.status, server.type ? `Type: ${server.type}` : '', server.target]
      .filter(Boolean)
      .join(' · '),
    choices: actions.map((a) => ({ kind: 'mcp-action', ...a })),
    servers,
    server,
    index: 0
  })
}

function showPluginPicker(c: ChatViewState, plugins: PluginInfo[]) {
  const choices: PickerChoice[] = plugins.map((p) => ({
    kind: 'plugin',
    value: p.name,
    label: `${p.enabled ? '✔' : '✘'} ${p.name}`,
    description: p.statusText,
    active: p.enabled
  }))
  setDrawer({
    chatKey: c.key,
    id: 'plugins',
    kind: 'picker',
    pickerKind: 'plugin',
    title: 'Plugins',
    sub: `${plugins.length} 個 plugin · ${providerName(c.provider)}`,
    choices,
    plugins,
    index: 0,
    actions: [{ id: 'plugins-refresh', label: '重新整理' }]
  })
}

function showPluginActionPicker(c: ChatViewState, plugin: PluginInfo, plugins: PluginInfo[]) {
  const actions: { value: string; label: string; description?: string }[] = []
  if (plugin.enabled) actions.push({ value: 'disable', label: 'Disable', description: '停用此 plugin' })
  else actions.push({ value: 'enable', label: 'Enable', description: '啟用此 plugin' })
  actions.push({ value: 'uninstall', label: 'Uninstall', description: '解除安裝' })
  actions.push({ value: 'back', label: 'Back', description: '回到清單' })
  setDrawer({
    chatKey: c.key,
    id: 'plugins',
    kind: 'picker',
    pickerKind: 'plugin-action',
    title: plugin.name,
    sub: `Status: ${plugin.statusText}`,
    choices: actions.map((a) => ({ kind: 'plugin-action', ...a })),
    plugins,
    plugin,
    index: 0
  })
}

function splitArgs(s: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

function openOrchDrawer(c: ChatViewState) {
  const cap = capabilities[c.provider]
  if (!cap?.orchestrator) {
    void openModelDrawer(c)
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'orchestrator',
    kind: 'orchestrator',
    title: 'Orchestrator 設定',
    sub: '分別指定規劃模型 (Planner) 與執行模型 (Executor) 及其思考強度',
    orchDraft: resolveOrchSelection(cap, c.orchestrator),
    orchField: 0,
    index: 0,
    actions: [
      { id: 'orch-all-models', label: '切換其他模型…' },
      { id: 'orch-save', label: '確認 ↵', primary: true }
    ]
  })
}

async function openModelDrawer(c: ChatViewState) {
  const cap = await ensureCapabilities(c.provider)
  const choices: PickerChoice[] = [
    {
      kind: 'model',
      value: '',
      label: 'Default (recommended)',
      description: cap.defaultModel ? `CLI 預設 · ${cap.defaultModel}` : 'CLI 預設模型',
      active: !c.model
    },
    ...cap.models.map((x) => ({
      kind: 'model' as const,
      value: x.id,
      label: x.name,
      description: x.description,
      active: c.model === x.id
    }))
  ]
  const activeIdx = choices.findIndex((ch) => ch.active)
  setDrawer({
    chatKey: c.key,
    id: 'model',
    kind: 'picker',
    pickerKind: 'model',
    title: 'Select model',
    sub: `${providerName(c.provider)} · 適用於目前及後續對話`,
    choices,
    index: activeIdx >= 0 ? activeIdx : 0,
    orchDraft: cap.orchestrator ? resolveOrchSelection(cap, c.orchestrator) : undefined,
    orchField: 0
  })
}

async function openModeDrawer(c: ChatViewState) {
  const cap = await ensureCapabilities(c.provider)
  const curMode = c.mode || defaultModeFor(c.provider)
  const choices: PickerChoice[] = cap.modes.map((x) => ({
    kind: 'mode',
    value: x.id,
    label: x.id,
    description: x.description,
    active: curMode === x.id
  }))
  const activeIdx = choices.findIndex((ch) => ch.active)
  setDrawer({
    chatKey: c.key,
    id: 'mode',
    kind: 'picker',
    pickerKind: 'mode',
    title: 'Select mode',
    sub: `目前：${curMode}`,
    choices,
    index: activeIdx >= 0 ? activeIdx : 0
  })
}

async function openEffortDrawer(c: ChatViewState) {
  if (isOrchestratorActive(c)) {
    openOrchDrawer(c)
    showToast('Orchestrator 的思考強度請在此分別設定 Planner 與 Executor')
    return
  }
  const cap = await ensureCapabilities(c.provider)
  const activeModel = findCurrentModelOption(cap, c.model)
  const efforts = activeModel?.efforts
  if (!efforts || efforts.length === 0) {
    showToast(`${activeModel?.name || '此模型'}為固定思考強度，不支援調整`, true)
    return
  }
  const choices: PickerChoice[] = [
    {
      kind: 'effort',
      value: '',
      label: 'Default',
      description: activeModel?.defaultEffort ? `模型預設 · ${activeModel.defaultEffort}` : '模型預設',
      active: !c.effort
    },
    ...efforts.map((e) => ({
      kind: 'effort' as const,
      value: e,
      label: e,
      active: c.effort === e
    }))
  ]
  const activeIdx = choices.findIndex((ch) => ch.active)
  setDrawer({
    chatKey: c.key,
    id: 'effort',
    kind: 'picker',
    pickerKind: 'effort',
    title: 'Select effort level',
    sub: `Model: ${activeModel?.name || modelLabel(c, c.model)}`,
    choices,
    index: activeIdx >= 0 ? activeIdx : 0
  })
}

async function openMcpDrawer(c: ChatViewState, arg: string) {
  if (arg) {
    setDrawer({
      chatKey: c.key,
      id: 'mcp',
      kind: 'info',
      title: `MCP · ${arg}`,
      sub: '執行中…',
      loading: true,
      index: 0
    })
    const res = await api.mcpRun(c.provider, splitArgs(arg), c.cwd)
    const out = res.output || (res.code === 0 ? 'Done' : 'Failed')
    setDrawer({
      chatKey: c.key,
      id: 'mcp',
      kind: 'info',
      title: `MCP · ${arg}`,
      infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
      copyText: out,
      index: 0,
      actions: [
        { id: 'mcp-refresh', label: '查看 MCP 清單', primary: true },
        { id: 'copy', label: '複製輸出' }
      ]
    })
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'mcp',
    kind: 'info',
    title: 'Manage MCP servers',
    sub: 'Checking MCP server health…',
    loading: true,
    index: 0
  })
  const res = await api.mcpList(c.provider, c.cwd)
  if (!activeDrawer || activeDrawer.chatKey !== c.key || activeDrawer.id !== 'mcp') return
  if (res.servers.length === 0) {
    const out = (res.raw || 'No MCP servers configured.') + '\n\n新增方式：/mcp add <名稱> <指令或網址> [參數...]'
    setDrawer({
      chatKey: c.key,
      id: 'mcp',
      kind: 'info',
      title: 'Manage MCP servers',
      sub: providerName(c.provider),
      infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
      copyText: out,
      index: 0,
      actions: [{ id: 'mcp-refresh', label: '重新檢查' }]
    })
    return
  }
  showMcpServerPicker(c, res.servers)
}

async function openPluginsDrawer(c: ChatViewState, arg: string) {
  if (arg) {
    setDrawer({
      chatKey: c.key,
      id: 'plugins',
      kind: 'info',
      title: `Plugin · ${arg}`,
      sub: '執行中…',
      loading: true,
      index: 0
    })
    const res = await api.runCliCommand(c.provider, ['plugin', ...splitArgs(arg)], c.cwd)
    const out = res.output || (res.code === 0 ? 'Done' : 'Failed')
    setDrawer({
      chatKey: c.key,
      id: 'plugins',
      kind: 'info',
      title: `Plugin · ${arg}`,
      infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
      copyText: out,
      index: 0,
      actions: [
        { id: 'plugins-refresh', label: '查看 Plugin 清單', primary: true },
        { id: 'copy', label: '複製輸出' }
      ]
    })
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'plugins',
    kind: 'info',
    title: 'Plugins',
    sub: '載入清單中…',
    loading: true,
    index: 0
  })
  const res = await api.listPlugins(c.provider, c.cwd)
  if (!activeDrawer || activeDrawer.chatKey !== c.key || activeDrawer.id !== 'plugins') return
  if (res.plugins.length === 0) {
    const out = res.raw || 'No plugins installed.'
    setDrawer({
      chatKey: c.key,
      id: 'plugins',
      kind: 'info',
      title: 'Plugins',
      sub: providerName(c.provider),
      infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
      copyText: out,
      index: 0,
      actions: [{ id: 'plugins-refresh', label: '重新整理' }]
    })
    return
  }
  showPluginPicker(c, res.plugins)
}

async function openUsageDrawer(c: ChatViewState) {
  setDrawer({
    chatKey: c.key,
    id: 'usage',
    kind: 'info',
    title: 'Usage & Quota',
    sub: `讀取 ${providerName(c.provider)} 額度資訊中…`,
    loading: true,
    index: 0
  })
  const info: UsageInfo = await api.getUsage(c.provider)
  if (!activeDrawer || activeDrawer.chatKey !== c.key || activeDrawer.id !== 'usage') return

  let html = ''
  if (info.quotas && info.quotas.length > 0) {
    html += `<div class="usage-grid">`
    for (const q of info.quotas) {
      const pct = q.percent
      const resetTxt = q.resetAt ? ` · 重置：${new Date(q.resetAt).toLocaleString('zh-TW')}` : ''
      html += `<div class="usage-row">
        <div class="usage-row-top">
          <span class="usage-name">${esc(q.group)} · ${esc(q.window)}</span>
          <span class="usage-meta">${esc(q.statusText)}${esc(resetTxt)}</span>
        </div>
        ${
          pct !== undefined
            ? `<div class="usage-bar-track"><div class="usage-bar-fill ${pct <= 15 ? 'low' : ''}" style="width:${Math.max(
                0,
                Math.min(100, pct)
              )}%"></div></div>`
            : ''
        }
      </div>`
    }
    html += `</div>`
  } else if (info.account && Object.keys(info.account).length > 0) {
    html += `<div class="kv-grid">`
    for (const [k, v] of Object.entries(info.account)) {
      html += `<div class="kv-k">${esc(k)}</div><div class="kv-v">${esc(v)}</div>`
    }
    html += `</div>`
  } else {
    html += `<pre class="drawer-pre">${esc(info.raw || '無額度資料')}</pre>`
  }

  const userTurns = c.messages.filter((m) => m.role === 'user').length
  const toolCalls = c.messages.reduce((n, m) => n + (m.tools?.length ?? 0), 0)
  html += `<div style="margin-top:10px;padding-top:8px;border-top:1px solid #2b2b30;font-size:12px;color:var(--muted)">目前對話：${userTurns} 輪提問 · ${toolCalls} 次工具呼叫</div>`

  setDrawer({
    chatKey: c.key,
    id: 'usage',
    kind: 'info',
    title: 'Usage & Quota',
    sub: providerName(c.provider),
    infoHtml: html,
    copyText: info.raw,
    index: 0,
    actions: [
      { id: 'usage-refresh', label: '重新整理', primary: true },
      ...(c.provider === 'claude' ? [{ id: 'open-terminal', label: '在終端機開 /usage' }] : [])
    ]
  })
}

function openStatusDrawer(c: ChatViewState) {
  const cap = capabilities[c.provider]
  const st = cliStatuses[c.provider]
  const modelText = isOrchestratorActive(c)
    ? `Orchestrator (${formatOrchSummary(cap, resolveOrchSelection(cap, c.orchestrator), true)})`
    : modelLabel(c, c.model)
  const rows: [string, string][] = [
    ['CLI', `${providerName(c.provider)}${st?.version ? ` (${st.version})` : ''}`],
    ['Session ID', c.sessionId ?? c.newSessionId ?? '新對話'],
    ['工作目錄', c.cwd ? shortPath(c.cwd) : '未指定'],
    ['模型', modelText],
    ['執行模式', c.mode || defaultModeFor(c.provider)],
    ['思考強度', isOrchestratorActive(c) ? '由 Planner / Executor 個別設定' : c.effort || '預設'],
    ['狀態', c.running ? '執行中…' : '待命'],
    ['對話統計', `${c.messages.length} 則訊息`]
  ]
  const infoHtml = `<div class="kv-grid">${rows
    .map(([k, v]) => `<div class="kv-k">${esc(k)}</div><div class="kv-v">${esc(v)}</div>`)
    .join('')}</div>`
  setDrawer({
    chatKey: c.key,
    id: 'status',
    kind: 'info',
    title: 'Session Status',
    sub: c.title,
    infoHtml,
    copyText: rows.map(([k, v]) => `${k}: ${v}`).join('\n'),
    index: 0,
    actions: [
      { id: 'copy', label: '複製狀態' },
      { id: 'open-terminal', label: '在終端機開啟' }
    ]
  })
}

async function openDoctorDrawer(c: ChatViewState) {
  setDrawer({
    chatKey: c.key,
    id: 'doctor',
    kind: 'info',
    title: 'CLI Doctor',
    sub: `檢查 ${providerName(c.provider)} 環境健康狀態中…`,
    loading: true,
    index: 0
  })
  const args = c.provider === 'claude' ? ['doctor'] : ['--version']
  const res = await api.runCliCommand(c.provider, args, c.cwd)
  if (!activeDrawer || activeDrawer.chatKey !== c.key || activeDrawer.id !== 'doctor') return
  let extra = ''
  if (c.provider === 'agy') {
    const u = await api.runCliCommand('agy', ['usage'], c.cwd)
    extra = `\n\n--- Quota ---\n${u.output}`
  }
  const out = (res.output || 'OK') + extra
  setDrawer({
    chatKey: c.key,
    id: 'doctor',
    kind: 'info',
    title: `${providerName(c.provider)} Doctor`,
    infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
    copyText: out,
    index: 0,
    actions: [
      { id: 'doctor-refresh', label: '重新檢查', primary: true },
      { id: 'copy', label: '複製報告' }
    ]
  })
}

async function openAgentsDrawer(c: ChatViewState) {
  if (c.provider === 'codex' || c.provider === 'opencode') {
    showToast(`${providerName(c.provider)} CLI 不提供 agents 列表指令`, true)
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'agents',
    kind: 'info',
    title: 'Agents',
    sub: '讀取中…',
    loading: true,
    index: 0
  })
  const res = await api.runCliCommand(c.provider, ['agents'], c.cwd)
  if (!activeDrawer || activeDrawer.chatKey !== c.key || activeDrawer.id !== 'agents') return
  const out = res.output || '目前沒有自訂或執行中的 Agents。'
  setDrawer({
    chatKey: c.key,
    id: 'agents',
    kind: 'info',
    title: `${providerName(c.provider)} Agents`,
    infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
    copyText: out,
    index: 0,
    actions: [{ id: 'copy', label: '複製內容' }]
  })
}

async function openSkillsDrawer(c: ChatViewState) {
  await ensureSkillsLoaded(c)
  const skills = c.skills.filter((s) => s.source !== 'command')
  if (skills.length === 0) {
    showToast('此專案與本機尚未發現任何自訂 Skills')
    return
  }
  const choices: PickerChoice[] = skills.map((s) => ({
    kind: 'skill',
    value: s.name,
    label: `/${s.name}`,
    description: s.description || s.source
  }))
  setDrawer({
    chatKey: c.key,
    id: 'skills',
    kind: 'picker',
    pickerKind: 'skill',
    title: 'Skills',
    sub: `${skills.length} 個可用 Skill（點選或按 Enter 帶入輸入框）`,
    choices,
    index: 0
  })
}

async function openChangelogDrawer(c: ChatViewState) {
  if (c.provider !== 'agy') {
    const st = cliStatuses[c.provider]
    setDrawer({
      chatKey: c.key,
      id: 'changelog',
      kind: 'info',
      title: `${providerName(c.provider)} 版本資訊`,
      infoHtml: `<pre class="drawer-pre">版本：${esc(st?.version || '未知')}</pre>`,
      index: 0,
      actions: [{ id: 'open-terminal', label: '在終端機開啟' }]
    })
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'changelog',
    kind: 'info',
    title: 'Antigravity Changelog',
    sub: '讀取更新紀錄中…',
    loading: true,
    index: 0
  })
  const res = await api.runCliCommand('agy', ['changelog'], c.cwd)
  if (!activeDrawer || activeDrawer.chatKey !== c.key || activeDrawer.id !== 'changelog') return
  const preview = res.output.split('\n').slice(0, 180).join('\n')
  setDrawer({
    chatKey: c.key,
    id: 'changelog',
    kind: 'info',
    title: 'Antigravity Changelog',
    infoHtml: `<pre class="drawer-pre">${esc(preview || '無資料')}</pre>`,
    copyText: preview,
    index: 0,
    actions: [{ id: 'copy', label: '複製紀錄' }]
  })
}

async function openConfigDrawer(c: ChatViewState) {
  setDrawer({
    chatKey: c.key,
    id: 'config',
    kind: 'info',
    title: `${providerName(c.provider)} 設定檔`,
    sub: '讀取中…',
    loading: true,
    index: 0
  })
  const cfg = await api.readCliConfig(c.provider)
  if (!activeDrawer || activeDrawer.chatKey !== c.key || activeDrawer.id !== 'config') return
  setDrawer({
    chatKey: c.key,
    id: 'config',
    kind: 'info',
    title: `${providerName(c.provider)} 設定檔`,
    sub: cfg.path,
    infoHtml: `<pre class="drawer-pre">${esc(cfg.exists ? cfg.content : '尚未建立設定檔')}</pre>`,
    copyText: cfg.content,
    configPath: cfg.path,
    index: 0,
    actions: [
      { id: 'reveal-config', label: '開啟檔案所在資料夾', primary: true },
      { id: 'copy', label: '複製內容' }
    ]
  })
}

async function openHelpDrawer(c: ChatViewState) {
  await ensureSkillsLoaded(c)
  const cmds = c.skills.filter((s) => s.source === 'command')
  const choices: PickerChoice[] = cmds.map((s) => ({
    kind: 'help',
    value: s.name,
    label: `/${s.name}${s.argsHint ? ` ${s.argsHint}` : ''}`,
    description: s.description
  }))
  setDrawer({
    chatKey: c.key,
    id: 'help',
    kind: 'picker',
    pickerKind: 'help',
    title: `${providerName(c.provider)} 指令一覽`,
    sub: '點選或按 Enter 執行 · 拖曳檔案可自動貼上路徑 · 點擊網址直接開啟',
    choices,
    index: 0
  })
}

async function handleDrawerAction(actId: string) {
  const c = activeKey ? chats.get(activeKey) : undefined
  const d = activeDrawer
  if (!c || !d) return
  if (actId === 'copy' && d.copyText) {
    api.copyText(d.copyText)
    showToast('已複製到剪貼簿')
  } else if (actId === 'orch-save' && d.orchDraft) {
    commitOrchestratorSelection(c, d.orchDraft)
  } else if (actId === 'orch-all-models') {
    await openModelDrawer(c)
  } else if (actId === 'mcp-refresh' || actId === 'mcp-back') {
    await openMcpDrawer(c, '')
  } else if (actId === 'plugins-refresh' || actId === 'plugins-back') {
    await openPluginsDrawer(c, '')
  } else if (actId === 'usage-refresh') {
    await openUsageDrawer(c)
  } else if (actId === 'doctor-refresh') {
    await openDoctorDrawer(c)
  } else if (actId === 'reveal-config' && d.configPath) {
    api.revealFolder(d.configPath)
  } else if (actId === 'open-terminal') {
    closeDrawer()
    await api.openInTerminal(c.provider, c.sessionId, c.cwd)
    showToast(`已在系統終端機開啟 ${providerName(c.provider)}`)
  }
}

/**
 * Intercept built-in CLI control & inspection slash commands locally so they open cleanly
 * in the docked drawer above the composer without polluting the transcript or requiring terminal escapes.
 */
async function tryHandleLocalSlashCommand(c: ChatViewState, prompt: string): Promise<boolean> {
  const m = prompt.match(/^\/([A-Za-z0-9_:-]+)(?:\s+([\s\S]*))?$/)
  if (!m) return false
  const cmd = m[1].toLowerCase()
  const arg = (m[2] ?? '').trim()
  const cap = await ensureCapabilities(c.provider)

  if (cmd === 'clear' || cmd === 'new') {
    closeDrawer()
    if (c.running) await stopChat(c.key)
    const cwd = c.cwd || (await api.ensureScratchDir())
    startNewSession(cwd, false)
    return true
  }

  if (cmd === 'terminal' || cmd === 'login' || cmd === 'auth') {
    closeDrawer()
    await api.openInTerminal(c.provider, c.sessionId, c.cwd)
    showToast(`已在系統原生終端機開啟 ${providerName(c.provider)}`)
    return true
  }

  if (cmd === 'copy') {
    const lastAssist = [...c.messages].reverse().find((x) => x.role === 'assistant' && x.text.trim())
    if (!lastAssist) {
      showToast('目前沒有可複製的 AI 回覆', true)
      return true
    }
    api.copyText(lastAssist.text)
    showToast('已複製最後一則 AI 回覆')
    return true
  }

  if (cmd === 'export') {
    if (c.messages.length === 0) {
      showToast('目前對話沒有內容可匯出', true)
      return true
    }
    const mdOut = c.messages
      .map((x) => (x.role === 'user' ? `## User\n\n${x.text}` : x.role === 'assistant' ? `## Assistant\n\n${x.text}` : `> ${x.text}`))
      .join('\n\n---\n\n')
    api.copyText(mdOut)
    showToast('已將完整對話 Markdown 複製到剪貼簿')
    return true
  }

  if (cmd === 'rename') {
    closeDrawer()
    if (!arg) {
      const s = findSession(c.key)
      if (s) openRenameModal(s)
      else showToast('用法：/rename <新標題>', true)
      return true
    }
    c.title = arg
    const s = findSession(c.key)
    if (s) {
      s.title = arg
      await api.updateMeta(s.provider, s.id, { title: arg })
    }
    renderSidebar()
    showToast(`已將對話重新命名為「${arg}」`)
    return true
  }

  if (cmd === 'mode') {
    if (arg) {
      const hit = cap.modes.find((x) => x.id.toLowerCase() === arg.toLowerCase() || x.name.toLowerCase() === arg.toLowerCase())
      if (!hit) {
        showToast(`不支援的模式「${arg}」`, true)
        return true
      }
      c.mode = hit.id
      localStorage.setItem(`opt:mode:${c.provider}`, hit.id)
      renderHeaderAndComposerState()
      showToast(`已切換模式：${hit.id}`)
      return true
    }
    await openModeDrawer(c)
    return true
  }

  if (cmd === 'plan' && !arg) {
    if (cap.modes.some((x) => x.id === 'plan')) {
      c.mode = 'plan'
      localStorage.setItem(`opt:mode:${c.provider}`, 'plan')
      renderHeaderAndComposerState()
      showToast('已切換模式：plan（僅分析與規劃）')
      return true
    }
  }

  if (cmd === 'model') {
    if (arg) {
      if (arg.toLowerCase() === 'orchestrator' && cap.orchestrator) {
        openOrchDrawer(c)
        return true
      }
      if (arg === 'default' || arg === '預設') {
        c.model = ''
        localStorage.setItem(`opt:model:${c.provider}`, '')
        renderHeaderAndComposerState()
        showToast(`已重設為預設模型${cap.defaultModel ? ` (${cap.defaultModel})` : ''}`)
        return true
      }
      const hit = cap.models.find(
        (x) => x.id.toLowerCase() === arg.toLowerCase() || x.name.toLowerCase() === arg.toLowerCase()
      )
      const nextId = hit ? hit.id : arg
      c.model = nextId
      localStorage.setItem(`opt:model:${c.provider}`, nextId)
      renderHeaderAndComposerState()
      showToast(`已切換模型：${hit ? hit.name : nextId}`)
      return true
    }
    await openModelDrawer(c)
    return true
  }

  if (cmd === 'effort') {
    if (isOrchestratorActive(c)) {
      openOrchDrawer(c)
      showToast('Orchestrator 的思考強度請於此分別設定')
      return true
    }
    const activeModel = findCurrentModelOption(cap, c.model)
    const efforts = activeModel?.efforts
    if (!efforts || efforts.length === 0) {
      showToast(`${activeModel?.name || '此模型'}為固定思考強度，不支援調整`, true)
      return true
    }
    if (arg) {
      if (arg === 'default' || arg === '預設') {
        c.effort = ''
        localStorage.setItem(`opt:effort:${c.provider}`, '')
        renderHeaderAndComposerState()
        showToast('已重設為模型預設思考強度')
        return true
      }
      const hit = efforts.find((e) => e.toLowerCase() === arg.toLowerCase())
      if (!hit) {
        showToast(`不支援「${arg}」，可用：${efforts.join(', ')}`, true)
        return true
      }
      c.effort = hit
      localStorage.setItem(`opt:effort:${c.provider}`, hit)
      renderHeaderAndComposerState()
      showToast(`已切換思考強度：${hit}`)
      return true
    }
    await openEffortDrawer(c)
    return true
  }

  if (cmd === 'mcp') {
    await openMcpDrawer(c, arg)
    return true
  }
  if (cmd === 'plugins' || cmd === 'plugin') {
    await openPluginsDrawer(c, arg)
    return true
  }
  if (cmd === 'usage' || cmd === 'cost') {
    await openUsageDrawer(c)
    return true
  }
  if (cmd === 'status' || cmd === 'context') {
    openStatusDrawer(c)
    return true
  }
  if (cmd === 'doctor') {
    await openDoctorDrawer(c)
    return true
  }
  if (cmd === 'agents') {
    await openAgentsDrawer(c)
    return true
  }
  if (cmd === 'skills') {
    await openSkillsDrawer(c)
    return true
  }
  if (cmd === 'changelog') {
    await openChangelogDrawer(c)
    return true
  }
  if (cmd === 'config' || cmd === 'settings') {
    await openConfigDrawer(c)
    return true
  }
  if (cmd === 'help') {
    await openHelpDrawer(c)
    return true
  }

  return false
}

async function sendCurrentPrompt(overrideText?: string) {
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!c || !isInstalled(c.provider)) return
  const raw = (overrideText ?? composerInput.value).trim()
  if (!raw) return
  const prompt = raw.replace(/^／/, '/')

  if (prompt.startsWith('/')) {
    hideSlashMenu()
    composerInput.value = ''
    c.draft = ''
    autoGrowComposer()
    if (await tryHandleLocalSlashCommand(c, prompt)) return
    if (c.running) {
      showToast('目前對話正在回覆中，請稍候或按停止後再送出 AI 指令', true)
      return
    }
  } else {
    if (c.running) return
    hideSlashMenu()
    closeDrawer()
    composerInput.value = ''
    c.draft = ''
    autoGrowComposer()
  }

  if (c.title === '新對話') {
    c.title = prompt.replace(/\s+/g, ' ').slice(0, 80)
  }

  c.messages.push({
    id: `u-${Date.now()}`,
    role: 'user',
    text: prompt,
    timestamp: Date.now()
  })
  const assistantMsg: ChatMessage = {
    id: `a-${Date.now()}`,
    role: 'assistant',
    text: '',
    tools: [],
    timestamp: Date.now(),
    streaming: true
  }
  c.messages.push(assistantMsg)
  c.running = true
  c.attention = false

  renderSidebar()
  renderMessages(true)

  const cap = capabilities[c.provider]
  const activeModel = findCurrentModelOption(cap, c.model)
  const useOrch = isOrchestratorActive(c) && Boolean(cap?.orchestrator)
  const orchSel = useOrch ? resolveOrchSelection(cap, c.orchestrator) : undefined
  const validEffort =
    !useOrch && activeModel?.efforts && activeModel.efforts.includes(c.effort) ? c.effort : undefined

  try {
    await api.sendPrompt({
      key: c.key,
      provider: c.provider,
      prompt,
      resumeId: c.sessionId,
      newSessionId: c.sessionId ? undefined : c.newSessionId,
      cwd: c.cwd,
      model: useOrch ? cap!.orchestrator!.baseModelId : c.model || undefined,
      mode: c.mode || undefined,
      effort: validEffort,
      orchestrator: orchSel
        ? {
            planner: formatOrchSpec(orchSel.plannerModel, orchSel.plannerEffort),
            executor: formatOrchSpec(orchSel.executorModel, orchSel.executorEffort)
          }
        : undefined
    })
  } catch (e: any) {
    assistantMsg.streaming = false
    assistantMsg.isError = true
    assistantMsg.text += `\n\n❌ ${e?.message ?? e}`
    c.running = false
    renderSidebar()
    renderMessages(true)
  }
}

async function stopChat(key: string) {
  const c = chats.get(key)
  if (!c) return
  await api.stopPrompt(key)
  c.running = false
  const last = c.messages[c.messages.length - 1]
  if (last && last.streaming) last.streaming = false
  renderSidebar()
  if (activeKey === key) renderMessages(false)
}

async function discardPendingChat(key: string) {
  await stopChat(key)
  chats.delete(key)
  if (activeKey === key) {
    activeKey = null
    activeKeyByProvider[provider] = null
  }
  renderSidebar()
}

// ---------------------------------------------------------------- stream events
api.onStreamEvent((ev: StreamEvent) => {
  const c = chats.get(ev.key)
  if (!c) return
  let last = c.messages[c.messages.length - 1]
  if (!last || last.role !== 'assistant') {
    last = { id: `a-${Date.now()}`, role: 'assistant', text: '', tools: [], streaming: true }
    c.messages.push(last)
  }

  if (ev.type === 'session') {
    if (ev.sessionId && !c.sessionId) {
      c.sessionId = ev.sessionId
      if (ev.sessionId !== c.key) alias.set(ev.sessionId, c.key)
      if (c.cwd) void api.rememberCwd(c.provider, ev.sessionId, c.cwd)
    }
    if (ev.model && !last.model) last.model = ev.model
    if (ev.skills && ev.skills.length) {
      const existing = new Set(c.skills.map((s) => s.name))
      for (const name of ev.skills) {
        if (name && !existing.has(name)) {
          c.skills.push({ name, source: 'command' })
          existing.add(name)
        }
      }
    }
    scheduleUpdateStreamingMessage(c, last)
    return
  }

  if (ev.type === 'text_delta') {
    last.text += ev.delta
    scheduleUpdateStreamingMessage(c, last)
    return
  }

  if (ev.type === 'replace_text') {
    if (!last.text || ev.text.length >= last.text.length) {
      last.text = ev.text
      scheduleUpdateStreamingMessage(c, last)
    }
    return
  }

  if (ev.type === 'thinking_delta') {
    last.thinking = (last.thinking || '') + ev.delta
    scheduleUpdateStreamingMessage(c, last)
    return
  }

  if (ev.type === 'tool_start') {
    if (!last.tools) last.tools = []
    const hit = last.tools.find((t) => t.id === ev.id)
    if (hit) {
      if (ev.summary) hit.summary = ev.summary
    } else {
      last.tools.push({ id: ev.id, name: ev.name, summary: ev.summary, status: 'running' })
    }
    scheduleUpdateStreamingMessage(c, last)
    return
  }

  if (ev.type === 'tool_done') {
    if (last.tools) {
      const hit = ev.id ? last.tools.find((t) => t.id === ev.id) : last.tools[last.tools.length - 1]
      if (hit) hit.status = ev.isError ? 'error' : 'done'
    }
    scheduleUpdateStreamingMessage(c, last)
    return
  }

  if (ev.type === 'permission_request') {
    c.pendingPerm = ev.request
    const isBg = c.key !== activeKey || !document.hasFocus()
    if (isBg) {
      c.attention = true
      if (notifyEnabled) {
        const s = findSession(c.key)
        const title = s?.title ?? c.title
        api.notify(`${providerName(c.provider)} · ${title}`, `需要確認權限：${ev.request.toolName}`, c.key)
      }
    }
    renderSidebar()
    if (c.key === activeKey) renderPermissionCard(c)
    return
  }

  if (ev.type === 'permission_resolved') {
    if (c.pendingPerm?.requestId === ev.requestId) {
      c.pendingPerm = undefined
      if (c.key === activeKey) renderPermissionCard(c)
    }
    return
  }

  if (ev.type === 'error') {
    last.isError = true
    const errLine = `> ⚠️ ${ev.message}`
    last.text = last.text ? `${last.text}\n\n${errLine}` : errLine
    scheduleUpdateStreamingMessage(c, last)
    return
  }

  if (ev.type === 'done') {
    c.running = false
    c.pendingPerm = undefined
    last.streaming = false
    if (last.tools) {
      for (const t of last.tools) if (t.status === 'running') t.status = 'done'
    }
    const isBg = c.key !== activeKey || !document.hasFocus()
    if (isBg) {
      c.attention = true
      if (notifyEnabled) {
        const s = findSession(c.key)
        const title = s?.title ?? c.title
        api.notify(`${providerName(c.provider)} · ${title}`, last.isError ? '執行發生錯誤' : '已完成回覆', c.key)
      }
    }
    renderSidebar()
    if (c.key === activeKey) renderMessages(false)
    void refresh(c.provider, true)
  }
})

api.onFocusSession((key) => {
  const c = chats.get(key)
  if (!c) return
  if (c.provider !== provider) {
    provider = c.provider
    localStorage.setItem('provider', provider)
  }
  void showChat(key)
})

// ---------------------------------------------------------------- slash commands & argument autocomplete
function buildSlashCandidates(c: ChatViewState, rawVal: string): SlashCandidate[] {
  const val = rawVal.replace(/^／/, '/')
  const cap = capabilities[c.provider]

  // Sub-argument completion for `/mode <arg>`, `/model <arg>`, `/effort <arg>`!
  const argMatch = val.match(/^\/(mode|model|effort)\s+(\S[^\r\n]*)$/i)
  if (argMatch && cap) {
    const subCmd = argMatch[1].toLowerCase()
    const q = argMatch[2].trim().toLowerCase()
    if (subCmd === 'mode') {
      return cap.modes
        .filter((m) => !q || m.id.toLowerCase().includes(q))
        .map((m) => ({
          insert: `/mode ${m.id}`,
          submitDirectly: true,
          name: `/mode ${m.id}`,
          tag: (c.mode || defaultModeFor(c.provider)) === m.id ? '目前' : '模式',
          isCommand: true,
          description: m.description
        }))
    }
    if (subCmd === 'model') {
      const items: SlashCandidate[] = [
        {
          insert: `/model default`,
          submitDirectly: true,
          name: `/model default`,
          tag: !c.model ? '目前' : '預設',
          isCommand: true,
          description: cap.defaultModel ? `使用 CLI 預設 (${cap.defaultModel})` : '使用 CLI 預設模型'
        },
        ...cap.models.map((m) => ({
          insert: `/model ${m.id}`,
          submitDirectly: true,
          name: `/model ${m.id}`,
          argsHint: m.name !== m.id ? m.name : undefined,
          tag: c.model === m.id ? '目前' : '模型',
          isCommand: true,
          description: m.description
        }))
      ]
      return items.filter(
        (it) => !q || it.name.toLowerCase().includes(q) || (it.argsHint ?? '').toLowerCase().includes(q)
      )
    }
    if (subCmd === 'effort') {
      const activeModel = findCurrentModelOption(cap, c.model)
      const efforts = activeModel?.efforts ?? []
      return efforts
        .filter((e) => !q || e.toLowerCase().includes(q))
        .map((e) => ({
          insert: `/effort ${e}`,
          submitDirectly: true,
          name: `/effort ${e}`,
          tag: c.effort === e ? '目前' : '強度',
          isCommand: true,
          description: `將 ${activeModel?.name || '模型'} 思考強度設為 ${e}`
        }))
    }
  }

  // Top-level `/<command-or-skill>` completion
  const cmdMatch = val.match(/^\/([^\s]*)$/)
  if (!cmdMatch) return []
  const q = cmdMatch[1].toLowerCase()
  const tagMap: Record<SlashSkill['source'], string> = {
    command: '指令',
    project: '專案',
    user: 'Skill',
    builtin: '內建'
  }
  const immediateNoArg = new Set([
    'model',
    'mode',
    'effort',
    'mcp',
    'plugins',
    'plugin',
    'usage',
    'cost',
    'status',
    'context',
    'doctor',
    'agents',
    'skills',
    'changelog',
    'config',
    'settings',
    'copy',
    'export',
    'help',
    'clear',
    'new',
    'terminal'
  ])

  return c.skills
    .filter((s) => s.name.toLowerCase().includes(q) || (s.description ?? '').toLowerCase().includes(q))
    .slice(0, 30)
    .map((s) => ({
      insert: immediateNoArg.has(s.name) ? `/${s.name}` : `/${s.name} `,
      submitDirectly: immediateNoArg.has(s.name),
      name: `/${s.name}`,
      argsHint: s.argsHint,
      tag: tagMap[s.source],
      isCommand: s.source === 'command',
      description: s.description
    }))
}

function updateSlashMenu() {
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!c) return hideSlashMenu()
  const list = buildSlashCandidates(c, composerInput.value)
  if (list.length === 0) return hideSlashMenu()

  slashItems = list
  if (slashIndex >= slashItems.length) slashIndex = 0

  slashMenuEl.innerHTML = slashItems
    .map(
      (it, idx) => `<div class="slash-item ${idx === slashIndex ? 'active' : ''}" data-idx="${idx}">
        <span class="slash-name">${esc(it.name)}</span>
        ${it.argsHint ? `<span class="slash-args">${esc(it.argsHint)}</span>` : ''}
        <span class="slash-tag ${it.isCommand ? 'cmd' : ''}">${esc(it.tag)}</span>
        <span class="slash-desc">${esc(it.description || '')}</span>
      </div>`
    )
    .join('')
  slashMenuEl.hidden = false
}

function hideSlashMenu() {
  slashMenuEl.hidden = true
  slashItems = []
  slashIndex = 0
}

function applySlashCandidate(cand: SlashCandidate) {
  hideSlashMenu()
  if (cand.submitDirectly) {
    void sendCurrentPrompt(cand.insert)
    return
  }
  composerInput.value = cand.insert
  const c = activeKey ? chats.get(activeKey) : undefined
  if (c) c.draft = composerInput.value
  autoGrowComposer()
  composerInput.focus()
  // Immediately show sub-options when selecting `/mode `, `/model `, or `/effort `!
  updateSlashMenu()
}

slashMenuEl.addEventListener('mousedown', (ev) => {
  const item = (ev.target as HTMLElement).closest<HTMLElement>('.slash-item')
  if (!item) return
  ev.preventDefault()
  const idx = parseInt(item.dataset.idx || '0', 10)
  if (slashItems[idx]) applySlashCandidate(slashItems[idx])
})

// ---------------------------------------------------------------- pin / rename / delete / clean
async function togglePin(s: SessionInfo) {
  const next = !s.pinned
  s.pinned = next
  await api.updateMeta(s.provider, s.id, { pinned: next })
  renderSidebar()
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
  const c = chats.get(chatKeyFor(s))
  if (c) c.title = s.title
  closeRenameModal()
  renderSidebar()
  if (reset) void refresh(s.provider, true)
}

function exitSelectMode() {
  selectMode = false
  selectedIds.clear()
  renderSidebar()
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

function openConfirmModal(opts: {
  title: string
  itemTitle?: string
  itemSub?: string
  warn?: string
  okLabel?: string
}): Promise<boolean> {
  const modal = $('confirm-modal')
  const titleEl = $('confirm-title')
  const warnEl = $('confirm-warn')
  const cardEl = $('confirm-card')
  const itemTitleEl = $('confirm-item-title')
  const itemSubEl = $('confirm-item-sub')
  const cancelBtn = $('confirm-cancel') as HTMLButtonElement
  const okBtn = $('confirm-ok') as HTMLButtonElement

  titleEl.textContent = opts.title
  warnEl.textContent = opts.warn ?? '此動作無法復原，刪除後將永久移除紀錄。'
  okBtn.textContent = opts.okLabel ?? '確認刪除'

  if (opts.itemTitle || opts.itemSub) {
    cardEl.hidden = false
    itemTitleEl.textContent = opts.itemTitle ?? ''
    itemTitleEl.hidden = !opts.itemTitle
    itemSubEl.textContent = opts.itemSub ?? ''
    itemSubEl.hidden = !opts.itemSub
  } else {
    cardEl.hidden = true
  }

  modal.hidden = false
  requestAnimationFrame(() => cancelBtn.focus())

  return new Promise<boolean>((resolve) => {
    const cleanup = (result: boolean) => {
      modal.hidden = true
      okBtn.removeEventListener('click', onOk)
      cancelBtn.removeEventListener('click', onCancel)
      modal.removeEventListener('click', onBackdrop)
      document.removeEventListener('keydown', onKey, true)
      resolve(result)
    }
    const onOk = () => cleanup(true)
    const onCancel = () => cleanup(false)
    const onBackdrop = (ev: MouseEvent) => {
      if (ev.target === modal) cleanup(false)
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        cleanup(false)
      }
    }
    okBtn.addEventListener('click', onOk)
    cancelBtn.addEventListener('click', onCancel)
    modal.addEventListener('click', onBackdrop)
    document.addEventListener('keydown', onKey, true)
  })
}

async function deleteSession(s: SessionInfo) {
  const ok = await openConfirmModal({
    title: '確定要刪除這個 session？',
    itemTitle: s.title,
    itemSub: s.id,
    okLabel: '刪除'
  })
  if (!ok) return
  const key = chatKeyFor(s)
  await stopChat(key)
  chats.delete(key)
  alias.delete(s.id)
  if (activeKey === key) activeKey = null
  if (activeKeyByProvider[s.provider] === key) activeKeyByProvider[s.provider] = null
  setStatus('刪除中…')
  try {
    await api.deleteSession(s.provider, s.id)
    sessions[s.provider] = sessions[s.provider].filter((x) => x.id !== s.id)
    renderSidebar()
    setStatus('已刪除')
  } catch (e: any) {
    setStatus(`刪除失敗：${e?.message ?? e}`, true)
  }
  void refresh(s.provider, true)
}

async function batchDeleteSessions(targets: SessionInfo[], label: string) {
  if (targets.length === 0) return
  const bytes = targets.reduce((acc, s) => acc + (s.sizeBytes ?? 0), 0)
  const ok = await openConfirmModal({
    title: `確定要刪除這 ${targets.length} 個 session？`,
    itemTitle: label,
    itemSub: bytes > 0 ? `共 ${targets.length} 個項目 · 約 ${fmtSize(bytes)}` : `共 ${targets.length} 個項目`,
    okLabel: `刪除 ${targets.length} 個`
  })
  if (!ok) return
  const p = targets[0].provider
  for (const s of targets) {
    const key = chatKeyFor(s)
    await stopChat(key)
    chats.delete(key)
    alias.delete(s.id)
    if (activeKey === key) activeKey = null
    if (activeKeyByProvider[p] === key) activeKeyByProvider[p] = null
  }
  setStatus(`正在刪除 ${targets.length} 個 session…`)
  const ids = targets.map((s) => s.id)
  const { deleted, failed } = await api.deleteSessions(p, ids)
  const idSet = new Set(ids)
  sessions[p] = sessions[p].filter((s) => !idSet.has(s.id))
  exitSelectMode()
  setStatus(failed > 0 ? `已刪除 ${deleted} 個，失敗 ${failed} 個` : `已刪除 ${deleted} 個 session`, failed > 0)
  void refresh(p, true)
}

// ---------------------------------------------------------------- UI events
function autoGrowComposer() {
  composerInput.style.height = 'auto'
  composerInput.style.height = `${Math.max(44, Math.min(220, composerInput.scrollHeight))}px`
}

$('composer-card').addEventListener('mousedown', (ev) => {
  const target = ev.target as HTMLElement
  if (target.closest('button') || target.closest('select') || target.closest('.mode-pill') || target === composerInput)
    return
  ev.preventDefault()
  if (!composerInput.disabled) composerInput.focus()
})

composerInput.addEventListener('input', () => {
  const c = activeKey ? chats.get(activeKey) : undefined
  if (c) c.draft = composerInput.value
  if (activeDrawer && composerInput.value.trim() !== '') closeDrawer()
  autoGrowComposer()
  updateSlashMenu()
})

function handleDrawerKeydown(ev: KeyboardEvent): boolean {
  if (ev.isComposing || ev.keyCode === 229) return false
  if (!slashMenuEl.hidden) return false
  if (
    !$('new-modal').hidden ||
    !$('rename-modal').hidden ||
    !$('clean-modal').hidden ||
    !$('confirm-modal').hidden
  )
    return false

  const c = activeKey ? chats.get(activeKey) : undefined
  const d = activeDrawer
  if (!c || !d || d.chatKey !== c.key) return false

  const ae = document.activeElement
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) {
    if (ae !== composerInput || composerInput.value.trim() !== '') return false
  }

  if (ev.key === 'Escape') {
    ev.preventDefault()
    cancelDrawer(c)
    return true
  }

  if (d.kind === 'orchestrator' && d.orchDraft) {
    if (ev.key === 'Tab') {
      ev.preventDefault()
      d.orchField = (((d.orchField ?? 0) + (ev.shiftKey ? 3 : 1)) % 4) as 0 | 1 | 2 | 3
      renderDrawer()
      return true
    }
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      ev.preventDefault()
      stepOrchField(c, ev.key === 'ArrowRight' ? 1 : -1)
      return true
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault()
      if (ev.repeat || (d.openedAt && Date.now() - d.openedAt < 300)) return true
      commitOrchestratorSelection(c, d.orchDraft)
      return true
    }
    return false
  }

  if (d.kind === 'picker' && d.choices && d.choices.length > 0) {
    const total = d.choices.length
    const activeChoice = d.choices[d.index]
    const inOrch = d.pickerKind === 'model' && activeChoice?.value === 'orchestrator' && Boolean(d.orchDraft)

    if (inOrch && ev.key === 'Tab') {
      ev.preventDefault()
      d.orchField = (((d.orchField ?? 0) + (ev.shiftKey ? 3 : 1)) % 4) as 0 | 1 | 2 | 3
      renderDrawer()
      return true
    }
    if (inOrch && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      ev.preventDefault()
      stepOrchField(c, ev.key === 'ArrowRight' ? 1 : -1)
      return true
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      updateDrawerSelection((d.index + (ev.key === 'ArrowDown' ? 1 : -1) + total) % total)
      return true
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault()
      if (ev.repeat || (d.openedAt && Date.now() - d.openedAt < 300)) return true
      void chooseDrawerChoice(c, d.index)
      return true
    }
    if (/^[1-9]$/.test(ev.key) && Number(ev.key) <= total) {
      ev.preventDefault()
      void chooseDrawerChoice(c, Number(ev.key) - 1)
      return true
    }
  }
  return false
}

composerInput.addEventListener('keydown', (ev) => {
  if (ev.isComposing || ev.keyCode === 229) return

  if (handlePermissionShortcut(ev)) {
    ev.stopPropagation()
    return
  }

  if (handleDrawerKeydown(ev)) {
    ev.stopPropagation()
    return
  }

  if (!slashMenuEl.hidden && slashItems.length > 0) {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      slashIndex = (slashIndex + 1) % slashItems.length
      updateSlashMenu()
      slashMenuEl.querySelector('.slash-item.active')?.scrollIntoView({ block: 'nearest' })
      return
    }
    if (ev.key === 'ArrowUp') {
      ev.preventDefault()
      slashIndex = (slashIndex - 1 + slashItems.length) % slashItems.length
      updateSlashMenu()
      slashMenuEl.querySelector('.slash-item.active')?.scrollIntoView({ block: 'nearest' })
      return
    }
    if (ev.key === 'Tab') {
      ev.preventDefault()
      const cand = slashItems[slashIndex]
      if (/^\/(model|mode|effort|mcp|plugins|plugin|rename|plan)$/i.test(cand.insert)) {
        hideSlashMenu()
        composerInput.value = `${cand.insert} `
        const c = activeKey ? chats.get(activeKey) : undefined
        if (c) c.draft = composerInput.value
        autoGrowComposer()
        composerInput.focus()
        updateSlashMenu()
      } else {
        applySlashCandidate(cand)
      }
      return
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault()
      ev.stopPropagation()
      const raw = composerInput.value.trim().replace(/^／/, '/')
      if (/^\/[A-Za-z0-9_:-]+$/.test(raw)) {
        const exact = slashItems.find((it) => it.name.toLowerCase() === raw.toLowerCase())
        if (
          exact?.submitDirectly ||
          /^\/(model|mode|effort|mcp|plugins|usage|status|doctor|agents|skills|changelog|config|help)$/i.test(raw)
        ) {
          void sendCurrentPrompt(raw)
          return
        }
      }
      applySlashCandidate(slashItems[slashIndex])
      return
    }
    if (ev.key === 'Escape') {
      ev.preventDefault()
      hideSlashMenu()
      return
    }
  }

  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault()
    ev.stopPropagation()
    void sendCurrentPrompt()
  }
})

selModel.addEventListener('change', () => {
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!c) return
  c.model = selModel.value
  localStorage.setItem(`opt:model:${c.provider}`, c.model)
  syncComposerControls(c)
})

selEffort.addEventListener('change', () => {
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!c) return
  c.effort = selEffort.value
  localStorage.setItem(`opt:effort:${c.provider}`, c.effort)
})

modePill.addEventListener('click', () => {
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!c) return
  if (activeDrawer?.id === 'mode') closeDrawer()
  else void openModeDrawer(c)
})

orchPill.addEventListener('click', () => {
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!c) return
  if (activeDrawer && (activeDrawer.id === 'orchestrator' || activeDrawer.id === 'model')) closeDrawer()
  else openOrchDrawer(c)
})

cliDrawerEl.addEventListener('click', (ev) => {
  const target = ev.target as HTMLElement
  if (target.closest('.drawer-close')) {
    closeDrawer()
    composerInput.focus()
    return
  }
  const actBtn = target.closest<HTMLButtonElement>('[data-drawer-act]')
  if (actBtn) {
    const act = actBtn.dataset.drawerAct
    if (act) void handleDrawerAction(act)
    composerInput.focus()
    return
  }
  const orchOpt = target.closest<HTMLButtonElement>('.orch-opt')
  if (orchOpt) {
    const c = activeKey ? chats.get(activeKey) : undefined
    const field = Number(orchOpt.dataset.orchField) as 0 | 1 | 2 | 3
    const val = orchOpt.dataset.orchVal ?? ''
    if (c && Number.isFinite(field)) updateOrchDraftField(c, field, val)
    composerInput.focus()
    return
  }
  const orchConfirm = target.closest<HTMLButtonElement>('.orch-confirm')
  if (orchConfirm) {
    const c = activeKey ? chats.get(activeKey) : undefined
    if (c && activeDrawer) void chooseDrawerChoice(c, activeDrawer.index)
    composerInput.focus()
    return
  }
  if (target.closest('.cli-orch-panel')) {
    composerInput.focus()
    return
  }
  const row = target.closest<HTMLElement>('.cli-menu-row')
  if (row) {
    const c = activeKey ? chats.get(activeKey) : undefined
    const idx = Number(row.dataset.pickIdx)
    if (c && activeDrawer && Number.isFinite(idx)) {
      const ch = activeDrawer.choices?.[idx]
      if (activeDrawer.pickerKind === 'model' && ch?.value === 'orchestrator' && idx !== activeDrawer.index) {
        updateDrawerSelection(idx)
      } else {
        void chooseDrawerChoice(c, idx)
      }
    }
    composerInput.focus()
  }
})

document.addEventListener('mousedown', (ev) => {
  if (!activeDrawer) return
  const target = ev.target as HTMLElement
  if (
    target.closest('#cli-drawer') ||
    target.closest('#orch-pill') ||
    target.closest('#mode-pill') ||
    target.closest('#slash-menu') ||
    target.closest('#btn-send')
  ) {
    return
  }
  closeDrawer()
})

$('btn-send').addEventListener('click', () => void sendCurrentPrompt())
$('btn-stop').addEventListener('click', () => {
  if (activeKey) void stopChat(activeKey)
})

// Clickable links and code block copy buttons
messagesEl.addEventListener('click', (ev) => {
  const target = ev.target as HTMLElement

  const link = target.closest<HTMLAnchorElement>('a[data-ext]')
  if (link) {
    ev.preventDefault()
    const href = link.getAttribute('href')
    if (href && /^https?:\/\//i.test(href)) api.openExternal(href)
    return
  }

  const copyBtn = target.closest<HTMLButtonElement>('.copy-code-btn')
  if (copyBtn) {
    const code = copyBtn.closest('.code-block')?.querySelector('pre code')?.textContent ?? ''
    api.copyText(code)
    copyBtn.textContent = '已複製 ✓'
    setTimeout(() => {
      copyBtn.textContent = '複製'
    }, 1500)
  }
})

// Drag & drop files anywhere in chat pane
let dragDepth = 0
chatPaneEl.addEventListener('dragenter', (ev) => {
  if (!activeKey || composerInput.disabled || !ev.dataTransfer?.types.includes('Files')) return
  ev.preventDefault()
  dragDepth++
  dropOverlayEl.hidden = false
})
chatPaneEl.addEventListener('dragover', (ev) => {
  if (!activeKey || composerInput.disabled || !ev.dataTransfer?.types.includes('Files')) return
  ev.preventDefault()
  ev.dataTransfer.dropEffect = 'copy'
})
chatPaneEl.addEventListener('dragleave', () => {
  if (dragDepth > 0) dragDepth--
  if (dragDepth === 0) dropOverlayEl.hidden = true
})
chatPaneEl.addEventListener('drop', (ev) => {
  dragDepth = 0
  dropOverlayEl.hidden = true
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!c || composerInput.disabled || !ev.dataTransfer?.files.length) return
  ev.preventDefault()
  const paths: string[] = []
  for (const f of Array.from(ev.dataTransfer.files)) {
    const p = api.getPathForFile(f)
    if (p) paths.push(quotePath(p))
  }
  if (paths.length) {
    const inserted = paths.join(' ') + ' '
    const start = composerInput.selectionStart ?? composerInput.value.length
    const end = composerInput.selectionEnd ?? composerInput.value.length
    composerInput.setRangeText(inserted, start, end, 'end')
    c.draft = composerInput.value
    autoGrowComposer()
    composerInput.focus()
  }
})

// Sidebar list clicks
listEl.addEventListener('click', async (ev) => {
  const target = ev.target as HTMLElement

  const niAction = target.closest<HTMLElement>('[data-ni]')?.dataset.ni
  if (niAction === 'copy') {
    const hint = cliStatuses[provider]?.installHint
    if (hint) {
      api.copyText(hint)
      setStatus('已複製安裝指令')
    }
    return
  }
  if (niAction === 'recheck') {
    setStatus('正在重新檢測 CLI…')
    await detectClis(true)
    await refresh(provider)
    return
  }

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
    if (action === 'discard') await discardPendingChat(key)
    else await showChat(key)
    return
  }
  const id = item.dataset.id!
  if (selectMode) {
    if (selectedIds.has(id)) selectedIds.delete(id)
    else selectedIds.add(id)
    renderSidebar()
    return
  }
  const s = sessions[provider].find((x) => x.id === id)
  if (!s) return
  if (action === 'stop') await stopChat(key)
  else if (action === 'delete') await deleteSession(s)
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
  else if (action === 'open-terminal') {
    if (!isInstalled(s.provider)) setStatus(`尚未安裝 ${providerName(s.provider)}`, true)
    else await api.openInTerminal(s.provider, s.id, s.cwd)
  } else if (action === 'pin') await togglePin(s)
  else if (action === 'rename') openRenameModal(s)
  else if (action === 'copy-command') {
    api.copyText(resumeCommand(s))
    setStatus('已複製 resume 指令')
  } else if (action === 'reveal') {
    if (s.cwd) api.revealFolder(s.cwd)
    else setStatus('不知道這個 session 的工作目錄', true)
  } else if (action === 'delete') await deleteSession(s)
})

psTriggerEl.addEventListener('click', (ev) => {
  ev.stopPropagation()
  const opening = psMenuEl.hidden
  if (opening) {
    renderProviderMenu()
    psMenuEl.hidden = false
    psTriggerEl.classList.add('open')
    psTriggerEl.setAttribute('aria-expanded', 'true')
  } else {
    closeProviderMenu()
  }
})

psMenuEl.addEventListener('click', (ev) => {
  const opt = (ev.target as HTMLElement).closest<HTMLButtonElement>('.ps-option')
  if (!opt) return
  const nextProv = opt.dataset.provider as ProviderId
  if (nextProv) selectProvider(nextProv)
})

document.addEventListener('click', (ev) => {
  if (!psMenuEl.hidden && !(ev.target as HTMLElement).closest('#provider-switcher')) {
    closeProviderMenu()
  }
})

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !psMenuEl.hidden) {
    closeProviderMenu()
  }
})

$('view-switch').addEventListener('click', (ev) => {
  const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('.vs-btn')
  if (!b) return
  groupMode = b.dataset.mode as GroupMode
  localStorage.setItem('groupMode', groupMode)
  renderSidebar()
})

$('btn-new').addEventListener('click', newSession)
$('btn-clean').addEventListener('click', openCleanModal)
$('btn-notify').addEventListener('click', () => {
  notifyEnabled = !notifyEnabled
  localStorage.setItem('notifyEnabled', notifyEnabled ? '1' : '0')
  renderSidebar()
  setStatus(notifyEnabled ? '已開啟桌面通知' : '已靜音桌面通知')
})
$('btn-refresh').addEventListener('click', async () => {
  await detectClis(true)
  await refresh(provider)
})
$('search').addEventListener('input', (ev) => {
  filter = (ev.target as HTMLInputElement).value
  renderSidebar()
})

// batch bar
$('btn-select-all').addEventListener('click', () => {
  const vis = visibleSessions()
  const allSelected = vis.length > 0 && vis.every((s) => selectedIds.has(s.id))
  if (allSelected) selectedIds.clear()
  else for (const s of vis) selectedIds.add(s.id)
  renderSidebar()
})
$('btn-batch-delete').addEventListener('click', () => {
  const targets = sessions[provider].filter((s) => selectedIds.has(s.id))
  void batchDeleteSessions(targets, '手動勾選的 session')
})
$('btn-batch-cancel').addEventListener('click', exitSelectMode)

// header buttons
$('btn-pin').addEventListener('click', () => {
  const s = activeKey ? findSession(activeKey) : undefined
  if (s) void togglePin(s)
})
$('btn-rename').addEventListener('click', () => {
  const s = activeKey ? findSession(activeKey) : undefined
  if (s) openRenameModal(s)
})
$('btn-terminal').addEventListener('click', () => {
  const c = activeKey ? chats.get(activeKey) : undefined
  if (!c || !isInstalled(c.provider)) return
  void api.openInTerminal(c.provider, c.sessionId, c.cwd)
})
$('btn-delete').addEventListener('click', () => {
  const s = activeKey ? findSession(activeKey) : undefined
  if (s) void deleteSession(s)
})

// new session modal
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

// rename modal
$('rename-save').addEventListener('click', () => void saveRename(false))
$('rename-reset').addEventListener('click', () => void saveRename(true))
$('rename-cancel').addEventListener('click', closeRenameModal)
$('rename-modal').addEventListener('click', (ev) => {
  if (ev.target === $('rename-modal')) closeRenameModal()
})
$('rename-input').addEventListener('keydown', (ev) => {
  if (ev.isComposing || ev.keyCode === 229) return
  if (ev.key === 'Enter') void saveRename(false)
  else if (ev.key === 'Escape') closeRenameModal()
})

// clean modal
$('clean-select-mode').addEventListener('click', () => {
  $('clean-modal').hidden = true
  selectMode = true
  selectedIds.clear()
  renderSidebar()
})
$('clean-close').addEventListener('click', () => ($('clean-modal').hidden = true))
$('clean-modal').addEventListener('click', (ev) => {
  if (ev.target === $('clean-modal')) $('clean-modal').hidden = true
})

window.addEventListener('keydown', (ev) => {
  if (ev.isComposing || ev.keyCode === 229) return
  const mod = api.platform === 'darwin' ? ev.metaKey : ev.ctrlKey
  if (mod && ev.key.toLowerCase() === 'n') {
    ev.preventDefault()
    newSession()
  } else if (mod && (ev.key === '=' || ev.key === '+' || ev.key === '-' || ev.key === '0')) {
    ev.preventDefault()
    if (ev.key === '0') setChatFontSize(DEFAULT_FONT_SIZE)
    else setChatFontSize(chatFontSize + (ev.key === '-' ? -1 : 1))
  } else if (handleDrawerKeydown(ev)) {
    return
  } else if (ev.key === 'Escape') {
    if (!slashMenuEl.hidden) hideSlashMenu()
    else if (!$('new-modal').hidden) $('new-modal').hidden = true
    else if (!$('rename-modal').hidden) closeRenameModal()
    else if (!$('clean-modal').hidden) $('clean-modal').hidden = true
    else if (selectMode) exitSelectMode()
  }
})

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
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  })
}

window.addEventListener('focus', () => {
  if (activeKey) {
    const c = chats.get(activeKey)
    if (c && c.attention) {
      c.attention = false
      renderSidebar()
    }
  }
  void refresh(provider, true)
})
setInterval(() => {
  if (document.hasFocus()) void refresh(provider, true)
}, 15000)
setInterval(renderSidebar, 60000)

renderSidebar()
void (async () => {
  await detectClis(false)
  await refresh(provider)
})()
