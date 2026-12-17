export type ProviderId = 'claude' | 'agy' | 'codex'

export interface SessionInfo {
  id: string
  provider: ProviderId
  title: string
  /** Original auto-extracted title before custom rename. */
  originalTitle?: string
  pinned?: boolean
  /** Working directory the session belongs to (needed to resume correctly). */
  cwd?: string
  /** Last modified time (epoch ms). */
  updatedAt: number
  sizeBytes?: number
  status?: string
}

export interface SessionMeta {
  title?: string
  pinned?: boolean
  cwd?: string
}

export interface StartPtyOptions {
  /** Unique key of the terminal in the renderer (session id or pending key). */
  key: string
  provider: ProviderId
  /** Resume an existing session id; omit to start a new session. */
  resumeId?: string
  /** For new Claude sessions: preassigned session id. */
  newSessionId?: string
  cwd?: string
  cols: number
  rows: number
}

export type SessionMenuAction =
  | 'open'
  | 'pin'
  | 'rename'
  | 'copy-command'
  | 'reveal'
  | 'delete'
  | null

export interface Api {
  homeDir: string
  platform: NodeJS.Platform
  windowsBuild: number
  listSessions(provider: ProviderId): Promise<SessionInfo[]>
  deleteSession(provider: ProviderId, id: string): Promise<void>
  deleteSessions(provider: ProviderId, ids: string[]): Promise<{ deleted: number; failed: number }>
  updateMeta(provider: ProviderId, id: string, patch: SessionMeta): Promise<void>
  confirm(message: string, detail?: string): Promise<boolean>
  pickFolder(defaultPath?: string): Promise<string | null>
  ensureScratchDir(): Promise<string>
  sessionMenu(opts: { pinned: boolean }): Promise<SessionMenuAction>
  copyText(text: string): void
  revealFolder(path: string): void
  openExternal(url: string): void
  getPathForFile(file: File): string
  notify(title: string, body: string, key: string): void
  onFocusSession(cb: (key: string) => void): void
  rememberCwd(provider: ProviderId, id: string, cwd: string): Promise<void>
  ptyStart(opts: StartPtyOptions): Promise<void>
  ptyWrite(key: string, data: string): void
  ptyResize(key: string, cols: number, rows: number): void
  ptyKill(key: string): Promise<void>
  onPtyData(cb: (key: string, data: string) => void): void
  onPtyExit(cb: (key: string, code: number) => void): void
}
