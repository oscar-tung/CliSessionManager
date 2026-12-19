export type ProviderId = 'claude' | 'agy' | 'codex' | 'opencode'

export interface CliStatus {
  provider: ProviderId
  installed: boolean
  version?: string
  installHint: string
}

export interface ModelOption {
  id: string
  name: string
  description?: string
  /** Supported effort levels for this specific model; empty/undefined means fixed reasoning (no effort selector). */
  efforts?: string[]
  defaultEffort?: string
  isOrchestrator?: boolean
}

export interface OrchestratorSelection {
  plannerModel: string
  plannerEffort: string
  executorModel: string
  executorEffort: string
}

export interface OrchestratorConfig {
  baseModelId: string
  planners: ModelOption[]
  executors: ModelOption[]
  defaults: OrchestratorSelection
}

export interface ModeOption {
  id: string
  name: string
  description: string
}

export interface ProviderCapabilities {
  provider: ProviderId
  defaultModel?: string
  defaultMode?: string
  defaultEffort?: string
  models: ModelOption[]
  modes: ModeOption[]
  orchestrator?: OrchestratorConfig
}

export interface SessionInfo {
  id: string
  provider: ProviderId
  title: string
  originalTitle?: string
  pinned?: boolean
  cwd?: string
  updatedAt: number
  sizeBytes?: number
  status?: string
}

export interface SessionMeta {
  title?: string
  pinned?: boolean
  cwd?: string
}

export interface ToolCallItem {
  id: string
  name: string
  summary?: string
  status: 'running' | 'done' | 'error'
}

export type PickerKind =
  | 'model'
  | 'mode'
  | 'effort'
  | 'mcp-server'
  | 'mcp-action'
  | 'plugin'
  | 'plugin-action'
  | 'skill'
  | 'help'

export interface PickerChoice {
  kind: PickerKind
  value: string
  label: string
  description?: string
  active?: boolean
}

export interface McpServerInfo {
  name: string
  target: string
  /** connected | failed | pending | enabled | disabled | unknown */
  status: string
  statusText: string
  type?: string
}

export interface McpRunResult {
  code: number
  output: string
}

export interface PluginInfo {
  name: string
  enabled: boolean
  statusText: string
}

export interface UsageQuotaRow {
  group: string
  window: string
  percent?: number
  statusText: string
  resetAt?: string
}

export interface UsageInfo {
  provider: ProviderId
  quotas?: UsageQuotaRow[]
  account?: Record<string, string>
  raw: string
}

export interface CliConfigInfo {
  path: string
  exists: boolean
  content: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  thinking?: string
  tools?: ToolCallItem[]
  choices?: PickerChoice[]
  pickerTitle?: string
  pickerSub?: string
  timestamp?: number
  model?: string
  streaming?: boolean
  isError?: boolean
}

export interface SlashSkill {
  name: string
  argsHint?: string
  description?: string
  source: 'command' | 'project' | 'user' | 'builtin'
}

export interface SendPromptOptions {
  key: string
  provider: ProviderId
  prompt: string
  resumeId?: string
  newSessionId?: string
  cwd?: string
  model?: string
  mode?: string
  effort?: string
  orchestrator?: { planner: string; executor: string }
}

export interface PermissionOption {
  optionId: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

export interface PermissionRequestPayload {
  requestId: string
  toolName: string
  title: string
  detail?: string
  options: PermissionOption[]
}

export type StreamEvent =
  | { type: 'session'; key: string; sessionId: string; model?: string; skills?: string[] }
  | { type: 'text_delta'; key: string; delta: string }
  | { type: 'thinking_delta'; key: string; delta: string }
  | { type: 'tool_start'; key: string; id: string; name: string; summary?: string }
  | { type: 'tool_done'; key: string; id?: string; isError?: boolean }
  | { type: 'permission_request'; key: string; request: PermissionRequestPayload }
  | { type: 'permission_resolved'; key: string; requestId: string }
  | { type: 'mode_changed'; key: string; mode: string }
  | { type: 'replace_text'; key: string; text: string }
  | { type: 'error'; key: string; message: string }
  | { type: 'done'; key: string; exitCode: number }

export interface AuthStatusInfo {
  provider: ProviderId
  loggedIn: boolean
  account?: string
  method?: string
  detail?: string
  raw: string
}

export type SessionMenuAction =
  | 'open'
  | 'open-terminal'
  | 'pin'
  | 'rename'
  | 'copy-command'
  | 'reveal'
  | 'delete'
  | null

export interface Api {
  homeDir: string
  platform: NodeJS.Platform
  checkClis(force?: boolean): Promise<Record<ProviderId, CliStatus>>
  getCapabilities(provider: ProviderId): Promise<ProviderCapabilities>
  mcpList(provider: ProviderId, cwd?: string): Promise<{ servers: McpServerInfo[]; raw: string; code: number }>
  mcpRun(provider: ProviderId, args: string[], cwd?: string): Promise<McpRunResult>
  runCliCommand(provider: ProviderId, args: string[], cwd?: string): Promise<McpRunResult>
  listPlugins(provider: ProviderId, cwd?: string): Promise<{ plugins: PluginInfo[]; raw: string; code: number }>
  getUsage(provider: ProviderId): Promise<UsageInfo>
  readCliConfig(provider: ProviderId): Promise<CliConfigInfo>
  listSessions(provider: ProviderId): Promise<SessionInfo[]>
  loadTranscript(provider: ProviderId, id: string): Promise<{ messages: ChatMessage[]; cwd?: string }>
  listSkills(provider: ProviderId, cwd?: string): Promise<SlashSkill[]>
  deleteSession(provider: ProviderId, id: string): Promise<void>
  deleteSessions(provider: ProviderId, ids: string[]): Promise<{ deleted: number; failed: number }>
  updateMeta(provider: ProviderId, id: string, patch: SessionMeta): Promise<void>
  rememberCwd(provider: ProviderId, id: string, cwd: string): Promise<void>
  pickFolder(defaultPath?: string): Promise<string | null>
  ensureScratchDir(): Promise<string>
  sessionMenu(opts: { pinned: boolean }): Promise<SessionMenuAction>
  copyText(text: string): void
  revealFolder(path: string): void
  openExternal(url: string): void
  openInTerminal(provider: ProviderId, resumeId?: string, cwd?: string): Promise<void>
  getAuthStatus(provider: ProviderId): Promise<AuthStatusInfo>
  cliLogin(provider: ProviderId, mode?: string, cwd?: string): Promise<McpRunResult>
  cancelCliLogin(provider: ProviderId): Promise<void>
  cliLogout(provider: ProviderId, cwd?: string): Promise<McpRunResult>
  openAuthTerminal(provider: ProviderId, action: 'login' | 'logout', extraArgs?: string[], cwd?: string): Promise<void>
  getPathForFile(file: File): string
  notify(title: string, body: string, key: string): void
  onFocusSession(cb: (key: string) => void): void
  sendPrompt(opts: SendPromptOptions): Promise<void>
  stopPrompt(key: string): Promise<void>
  replyPermission(key: string, requestId: string, optionId: string): Promise<void>
  onStreamEvent(cb: (ev: StreamEvent) => void): void
}
