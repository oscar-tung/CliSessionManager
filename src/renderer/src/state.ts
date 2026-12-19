import { ALL_PROVIDERS, PROVIDERS, buildResumeCommandLine, providerName } from '../../shared/providers'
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
  SlashSkill
} from '../../shared/types'

export { ALL_PROVIDERS, PROVIDERS, buildResumeCommandLine, providerName }

declare global {
  interface Window {
    api: Api
  }
}

export const api = window.api

export interface ChatViewState {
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

export interface SlashCandidate {
  insert: string
  submitDirectly?: boolean
  name: string
  argsHint?: string
  tag: string
  isCommand?: boolean
  description?: string
}

export type GroupMode = 'project' | 'time'

export interface DrawerAction {
  id: string
  label: string
  primary?: boolean
}

export interface DrawerState {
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

export const DEFAULT_FONT_SIZE = 15
export const NO_FOLDER = '\u0000no-folder'
export const PINNED_GROUP = '\u0000pinned'

export const ICON_STOP =
  '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="1.5"/></svg>'
export const ICON_TRASH =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5h11M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M12 4.5l-.6 8.2a1.2 1.2 0 0 1-1.2 1.1H5.8a1.2 1.2 0 0 1-1.2-1.1L4 4.5"/></svg>'
export const ICON_CLOSE =
  '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>'

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

export const listEl = $('list')
export const statusEl = $('status')
export const chatPaneEl = $('chat-pane')
export const messagesEl = $('messages')
export const composerInput = $('composer-input') as HTMLTextAreaElement
export const slashMenuEl = $('slash-menu')
export const cliDrawerEl = $('cli-drawer')
export const cliToastEl = $('cli-toast')
export const dropOverlayEl = $('drop-overlay')
export const selModel = $('sel-model') as HTMLSelectElement
export const selEffort = $('sel-effort') as HTMLSelectElement
export const orchPill = $('orch-pill') as HTMLButtonElement
export const modePill = $('mode-pill') as HTMLSpanElement
export const permCardEl = $('perm-card')
export const psTriggerEl = $('ps-trigger') as HTMLButtonElement
export const psDotEl = $('ps-dot')
export const psLabelEl = $('ps-label')
export const psMetaEl = $('ps-meta')
export const psMenuEl = $('ps-menu')

const initialFontSize = Math.min(
  22,
  Math.max(12, parseInt(localStorage.getItem('chatFontSize') || String(DEFAULT_FONT_SIZE), 10) || DEFAULT_FONT_SIZE)
)
document.documentElement.style.setProperty('--chat-fs', `${initialFontSize}px`)

export const ui = {
  provider: ((localStorage.getItem('provider') as ProviderId) || 'claude') as ProviderId,
  groupMode: ((localStorage.getItem('groupMode') as GroupMode) || 'project') as GroupMode,
  notifyEnabled: localStorage.getItem('notifyEnabled') !== '0',
  chatFontSize: initialFontSize,
  selectMode: false,
  activeKey: null as string | null,
  filter: '',
  renameTarget: null as SessionInfo | null,
  slashItems: [] as SlashCandidate[],
  slashIndex: 0,
  activeDrawer: null as DrawerState | null
}

export const selectedIds = new Set<string>()
export const cliStatuses: Partial<Record<ProviderId, CliStatus>> = {}
export const capabilities: Partial<Record<ProviderId, ProviderCapabilities>> = {}
export const sessions: Record<ProviderId, SessionInfo[]> = { claude: [], agy: [], codex: [], opencode: [] }
export const loaded: Record<ProviderId, boolean> = { claude: false, agy: false, codex: false, opencode: false }
export const chats = new Map<string, ChatViewState>()
/** Remember each provider's active chat so switching providers always shows that AI's own chat & models. */
export const activeKeyByProvider: Record<ProviderId, string | null> = {
  claude: null,
  agy: null,
  codex: null,
  opencode: null
}
export const alias = new Map<string, string>()
export const collapsed = new Set<string>(JSON.parse(localStorage.getItem('collapsed') || '[]'))

// ---------------------------------------------------------------- shared helpers
export function isInstalled(p: ProviderId): boolean {
  return cliStatuses[p]?.installed !== false
}
export function basename(p: string): string {
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}
export function shortPath(p: string): string {
  const h = api.homeDir
  return p.toLowerCase().startsWith(h.toLowerCase()) ? '~' + p.slice(h.length) : p
}
export function normalizePath(p: string): string {
  return p.replace(/[\\/]+$/, '')
}
export function isHomeDir(cwd: string): boolean {
  const a = normalizePath(cwd)
  const b = normalizePath(api.homeDir)
  return api.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}
export function isScratch(cwd?: string): boolean {
  if (!cwd) return false
  if (/[\\/]scratch-workspaces[\\/]/i.test(cwd)) return true
  if (/[\\/]AppData[\\/]Local[\\/]Temp(?:[\\/]|$)/i.test(cwd)) return true
  if (/^\/(?:private\/)?(?:tmp|var\/folders)(?:\/|$)/i.test(cwd)) return true
  return /^scratch(?:pad)?(?:[-_]|$)/i.test(basename(cwd))
}
export function projectRoot(cwd: string): string {
  const m = cwd.match(/^(.*?)[\\/]\.claude[\\/]worktrees(?:[\\/].*)?$/i)
  return m && m[1] ? normalizePath(m[1]) : normalizePath(cwd)
}
export function projectLabel(cwd?: string): string {
  if (!cwd || isScratch(cwd)) return '無資料夾 / 暫存'
  const root = projectRoot(cwd)
  return isHomeDir(root) ? '~ (家目錄)' : basename(root)
}
export function relTime(ms: number): string {
  const s = (Date.now() - ms) / 1000
  if (s < 60) return '剛剛'
  if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`
  if (s < 86400) return `${Math.floor(s / 3600)} 小時前`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} 天前`
  return new Date(ms).toLocaleDateString('zh-TW')
}
export function fmtSize(b?: number): string {
  if (b === undefined) return ''
  if (b < 1024) return `${b} B`
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(0)} KB`
  return `${(b / 1024 ** 2).toFixed(1)} MB`
}
export function dateBucket(ms: number): string {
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
export function setStatus(msg: string, error = false): void {
  statusEl.textContent = msg
  statusEl.classList.toggle('error', error)
}
export function chatKeyFor(s: SessionInfo): string {
  return alias.get(s.id) ?? s.id
}
export function findSession(key: string): SessionInfo | undefined {
  const c = chats.get(key)
  const id = c?.sessionId ?? key
  for (const p of ALL_PROVIDERS) {
    const hit = sessions[p].find((s) => s.id === id)
    if (hit) return hit
  }
  return undefined
}
export function resumeCommand(s: SessionInfo): string {
  const cmd = buildResumeCommandLine(s.provider, s.id)
  if (!s.cwd) return cmd
  return api.platform === 'win32' ? `cd /d "${s.cwd}" && ${cmd}` : `cd '${s.cwd}' && ${cmd}`
}
export function quotePath(p: string): string {
  if (api.platform === 'win32') {
    return /[\s&()[\]{}^=;!'+,`]/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p
  }
  return /[\s'"\\$`!*?()[\]{};&|<>]/.test(p) ? `'${p.replace(/'/g, "'\\''")}'` : p
}
export function autoGrowComposer(): void {
  composerInput.style.height = 'auto'
  composerInput.style.height = `${Math.max(44, Math.min(220, composerInput.scrollHeight))}px`
}
export function setChatFontSize(next: number): void {
  const clamped = Math.min(22, Math.max(12, next))
  if (clamped === ui.chatFontSize) return
  ui.chatFontSize = clamped
  localStorage.setItem('chatFontSize', String(ui.chatFontSize))
  document.documentElement.style.setProperty('--chat-fs', `${ui.chatFontSize}px`)
  autoGrowComposer()
  setStatus(`對話字體：${ui.chatFontSize}px`)
}
export function defaultModeFor(p: ProviderId): string {
  return capabilities[p]?.defaultMode || PROVIDERS[p].defaultMode
}
export function visibleSessions(): SessionInfo[] {
  const q = ui.filter.toLowerCase()
  return sessions[ui.provider].filter(
    (s) =>
      !q ||
      s.title.toLowerCase().includes(q) ||
      (s.originalTitle ?? '').toLowerCase().includes(q) ||
      (s.cwd ?? '').toLowerCase().includes(q) ||
      s.id.includes(q)
  )
}

let toastTimer: number | undefined
export function showToast(text: string, isError = false): void {
  if (toastTimer) window.clearTimeout(toastTimer)
  cliToastEl.textContent = text
  cliToastEl.classList.toggle('err', isError)
  cliToastEl.hidden = false
  setStatus(text, isError)
  toastTimer = window.setTimeout(() => {
    cliToastEl.hidden = true
  }, 2800)
}

// ---------------------------------------------------------------- model & orchestrator helpers
export function findCurrentModelOption(cap: ProviderCapabilities | undefined, modelValue: string): ModelOption | undefined {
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

export function defaultOrchEffort(efforts?: string[]): string {
  if (!efforts || efforts.length === 0) return ''
  return efforts.includes('high') ? 'high' : efforts[efforts.length - 1]
}

export function resolveOrchSelection(
  cap: ProviderCapabilities | undefined,
  saved?: OrchestratorSelection
): OrchestratorSelection {
  const oc = cap?.orchestrator
  if (!oc) return { plannerModel: '', plannerEffort: '', executorModel: '', executorEffort: '' }
  const pm =
    oc.planners.find((m) => m.id === saved?.plannerModel) ??
    oc.planners.find((m) => m.id === oc.defaults.plannerModel) ??
    oc.planners[0]
  const em =
    oc.executors.find((m) => m.id === saved?.executorModel) ??
    oc.executors.find((m) => m.id === oc.defaults.executorModel) ??
    oc.executors[0]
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

export function shortModelName(cap: ProviderCapabilities | undefined, id: string): string {
  const name = cap?.models.find((m) => m.id === id)?.name || id
  return name.replace(/^(?:Gemini(?:\s+4)?|Claude)\s+/i, '')
}

export function formatOrchSpec(modelId: string, effort: string): string {
  return effort ? `${modelId}-${effort}` : modelId
}

export function formatOrchSummary(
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

export function isOrchestratorActive(c: ChatViewState): boolean {
  const cap = capabilities[c.provider]
  if (c.provider !== 'agy' || !cap?.orchestrator) return false
  return c.model === 'orchestrator' || (!c.model && cap.defaultModel === 'Orchestrator')
}
