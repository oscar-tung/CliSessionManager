import { ChildProcess, spawn } from 'child_process'
import { existsSync } from 'fs'
import { homedir } from 'os'
import type {
  PermissionOption,
  PermissionRequestPayload,
  SendPromptOptions,
  StreamEvent
} from '../shared/types'
import pkg from '../../package.json'
import { resolveCliBinary } from './cliDetect'
import { getShellEnv } from './shellEnv'
import { summarizeToolArgs } from './toolSummary'

interface PendingRpc {
  resolve: (value: any) => void
  reject: (err: Error) => void
}

interface PendingPermission {
  key: string
  sessionId: string
  rpcId: string | number
  options: PermissionOption[]
}

interface ActiveKeyState {
  sessionId: string
  stopped?: boolean
}

export class AcpClient {
  private proc: ChildProcess | null = null
  private initPromise: Promise<void> | null = null
  private nextId = 1
  private pendingRpc = new Map<number, PendingRpc>()
  private buffer = ''

  /** key -> ACP sessionId */
  private keySessions = new Map<string, string>()
  /** ACP sessionId -> currently active key */
  private sessionToKey = new Map<string, string>()
  /** keys currently executing session/prompt */
  private activeKeys = new Map<string, ActiveKeyState>()
  /** requestId -> pending permission RPC info */
  private pendingPerms = new Map<string, PendingPermission>()

  constructor(
    private provider: 'agy' | 'opencode',
    private acpArgs: string[],
    private emit: (ev: StreamEvent) => void
  ) {}

  private async ensureReady(): Promise<void> {
    if (this.proc && !this.proc.killed && this.initPromise) {
      return this.initPromise
    }
    this.initPromise = this.startAndInit()
    try {
      await this.initPromise
    } catch (err) {
      this.initPromise = null
      throw err
    }
  }

  private async startAndInit(): Promise<void> {
    const env = await getShellEnv()
    const resolved = resolveCliBinary(this.provider, env)
    if (!resolved) {
      throw new Error(`找不到 ${this.provider} CLI 執行檔`)
    }

    const args = [...resolved.prefixArgs, ...this.acpArgs]
    const child = spawn(resolved.file, args, {
      cwd: homedir(),
      env: env as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })

    this.proc = child
    this.buffer = ''

    child.stdout?.on('data', (chunk: Buffer | string) => {
      this.buffer += chunk.toString()
      let idx: number
      while ((idx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, idx).trim()
        this.buffer = this.buffer.slice(idx + 1)
        if (!line) continue
        this.handleLine(line)
      }
    })

    child.stderr?.on('data', () => {
      // ACP server may log diagnostics to stderr; ignore unless process crashes
    })

    child.on('error', (err) => {
      this.handleProcessExit(err)
    })

    child.on('close', (code) => {
      this.handleProcessExit(new Error(`${this.provider} acp ended (code ${code ?? 1})`))
    })

    await this.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: pkg.name || 'cli-session-manager', version: pkg.version || '0.3.0' }
    })
  }

  private handleProcessExit(err: Error): void {
    this.proc = null
    this.initPromise = null

    for (const [, pending] of this.pendingRpc) {
      pending.reject(err)
    }
    this.pendingRpc.clear()

    for (const [reqId, perm] of this.pendingPerms) {
      this.emit({ type: 'permission_resolved', key: perm.key, requestId: reqId })
    }
    this.pendingPerms.clear()

    for (const [key] of this.activeKeys) {
      this.emit({ type: 'error', key, message: err.message })
      this.emit({ type: 'done', key, exitCode: 1 })
    }
    this.activeKeys.clear()
    this.keySessions.clear()
    this.sessionToKey.clear()
  }

  private sendRaw(payload: unknown): void {
    if (!this.proc?.stdin || this.proc.stdin.destroyed) {
      throw new Error('agy acp stdin is not writable')
    }
    this.proc.stdin.write(JSON.stringify(payload) + '\n')
  }

  private request(method: string, params: unknown): Promise<any> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pendingRpc.set(id, { resolve, reject })
      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        this.pendingRpc.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private notify(method: string, params: unknown): void {
    try {
      this.sendRaw({ jsonrpc: '2.0', method, params })
    } catch {
      // ignore if process already gone
    }
  }

  private respond(id: string | number, result: unknown): void {
    try {
      this.sendRaw({ jsonrpc: '2.0', id, result })
    } catch {
      // ignore if process already gone
    }
  }

  private handleLine(line: string): void {
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }

    // Response to our outgoing JSON-RPC request
    if (msg.id !== undefined && !msg.method) {
      const pending = this.pendingRpc.get(Number(msg.id))
      if (!pending) return
      this.pendingRpc.delete(Number(msg.id))
      if (msg.error) {
        pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    // Server-initiated request (e.g. session/request_permission)
    if (msg.id !== undefined && msg.method) {
      if (msg.method === 'session/request_permission') {
        this.handlePermissionRequest(msg.id, msg.params)
      } else {
        this.respond(msg.id, {})
      }
      return
    }

    // Server notification
    if (msg.method === 'session/update' && msg.params) {
      this.handleSessionUpdate(msg.params)
    }
  }

  private handlePermissionRequest(rpcId: string | number, params: any): void {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : ''
    const key = this.sessionToKey.get(sessionId)
    if (!key) {
      this.respond(rpcId, { outcome: { outcome: 'cancelled' } })
      return
    }

    const requestId = `${this.provider}-acp-${rpcId}`
    const tc = params?.toolCall || {}
    const toolName = String(tc.title || tc.kind || 'tool')
    const rawDetail =
      summarizeToolArgs(toolName, tc.rawInput) ||
      (typeof tc.rawInput === 'string'
        ? tc.rawInput
        : tc.rawInput
          ? JSON.stringify(tc.rawInput, null, 2)
          : undefined)

    const options: PermissionOption[] = Array.isArray(params?.options)
      ? params.options.map((opt: any) => ({
          optionId: String(opt.optionId || ''),
          name: String(opt.name || opt.optionId || ''),
          kind: normalizeOptionKind(opt.kind)
        }))
      : [
          { optionId: 'allow', name: '允許一次', kind: 'allow_once' },
          { optionId: 'deny', name: '拒絕', kind: 'reject_once' }
        ]

    const isEditTool =
      tc.kind === 'edit' || /\b(edit|write|replace|patch|create|modify)\b/i.test(`${tc.kind ?? ''} ${toolName}`)
    if (this.provider === 'agy' && isEditTool && !options.some((o) => o.kind === 'allow_always')) {
      const allowIdx = options.findIndex((o) => o.kind === 'allow_once')
      options.splice(allowIdx >= 0 ? allowIdx + 1 : 1, 0, {
        optionId: '__accept_edits__',
        name: '允許並自動接受本對話編輯',
        kind: 'allow_always'
      })
    }

    this.pendingPerms.set(requestId, { key, sessionId, rpcId, options })
    const request: PermissionRequestPayload = {
      requestId,
      toolName,
      title: String(tc.title || toolName),
      detail: rawDetail,
      options
    }
    this.emit({ type: 'permission_request', key, request })
  }

  private handleSessionUpdate(params: any): void {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : ''
    const key = this.sessionToKey.get(sessionId)
    if (!key) return

    const upd = params?.update || params
    const kind = upd?.sessionUpdate
    if (kind === 'agent_thought_chunk') {
      const text = extractContentText(upd.content)
      if (text) this.emit({ type: 'thinking_delta', key, delta: text })
      return
    }
    if (kind === 'agent_message_chunk') {
      const text = extractContentText(upd.content)
      if (text) this.emit({ type: 'text_delta', key, delta: text })
      return
    }
    if (kind === 'tool_call') {
      const id = String(upd.toolCallId || upd.id || '')
      const name = String(upd.title || upd.kind || 'tool')
      const summary = summarizeToolArgs(name, upd.rawInput)
      this.emit({ type: 'tool_start', key, id, name, summary })
      return
    }
    if (kind === 'tool_call_update') {
      const id = String(upd.toolCallId || upd.id || '')
      const status = String(upd.status || '')
      if (status === 'completed' || status === 'failed') {
        this.emit({ type: 'tool_done', key, id, isError: status === 'failed' })
      }
    }
  }

  async send(o: SendPromptOptions): Promise<void> {
    const key = o.key
    if (this.activeKeys.has(key)) {
      await this.stop(key)
    }

    await this.ensureReady()

    const cwd = o.cwd && existsSync(o.cwd) ? o.cwd : homedir()
    let sessionId = this.keySessions.get(key) || (o.resumeId ? o.resumeId : undefined)

    if (!sessionId) {
      const res = await this.request('session/new', { cwd, mcpServers: [] })
      sessionId = String(res?.sessionId || '')
    } else if (!this.keySessions.has(key) && o.resumeId) {
      try {
        await this.request('session/resume', { sessionId: o.resumeId, cwd, mcpServers: [] })
        sessionId = o.resumeId
      } catch {
        try {
          await this.request('session/load', { sessionId: o.resumeId, cwd, mcpServers: [] })
          sessionId = o.resumeId
        } catch {
          const res = await this.request('session/new', { cwd, mcpServers: [] })
          sessionId = String(res?.sessionId || '')
        }
      }
    }

    if (!sessionId) {
      this.emit({ type: 'error', key, message: `無法建立 ${this.provider} ACP session` })
      this.emit({ type: 'done', key, exitCode: 1 })
      return
    }

    this.keySessions.set(key, sessionId)
    this.sessionToKey.set(sessionId, key)
    const state: ActiveKeyState = { sessionId }
    this.activeKeys.set(key, state)

    this.emit({ type: 'session', key, sessionId, model: o.model })

    if (o.mode) {
      try {
        await this.request('session/set_mode', { sessionId, modeId: o.mode })
      } catch {
        try {
          await this.request('session/set_config_option', { sessionId, configId: 'mode', value: o.mode })
        } catch {
          // ignore unsupported mode error
        }
      }
    }
    if (o.model) {
      try {
        await this.request('session/set_model', { sessionId, modelId: o.model })
      } catch {
        try {
          await this.request('session/set_config_option', { sessionId, configId: 'model', value: o.model })
        } catch {
          // ignore unsupported model error
        }
      }
    }
    if (o.effort) {
      try {
        await this.request('session/set_config_option', {
          sessionId,
          configId: 'thought_level',
          value: o.effort
        })
      } catch {
        // ignore unsupported config option
      }
    }

    try {
      await this.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: o.prompt }]
      })
      this.clearKeyPendingPerms(key)
      this.activeKeys.delete(key)
      this.emit({ type: 'done', key, exitCode: 0 })
    } catch (err) {
      this.clearKeyPendingPerms(key)
      this.activeKeys.delete(key)
      const msg = err instanceof Error ? err.message : String(err)
      if (!state.stopped) {
        this.emit({ type: 'error', key, message: msg })
      }
      this.emit({ type: 'done', key, exitCode: state.stopped ? 0 : 1 })
    }
  }

  replyPermission(key: string, requestId: string, optionId: string): boolean {
    const entry = this.pendingPerms.get(requestId)
    if (!entry || entry.key !== key) return false
    this.pendingPerms.delete(requestId)

    if (optionId === '__accept_edits__') {
      const realOpt = entry.options.find((o) => o.kind === 'allow_once')?.optionId || 'allow'
      void this.request('session/set_mode', { sessionId: entry.sessionId, modeId: 'accept-edits' }).catch(() =>
        this.request('session/set_config_option', {
          sessionId: entry.sessionId,
          configId: 'mode',
          value: 'accept-edits'
        }).catch(() => {})
      )
      this.respond(entry.rpcId, { outcome: { outcome: 'selected', optionId: realOpt } })
      this.emit({ type: 'mode_changed', key, mode: 'accept-edits' })
      this.emit({ type: 'permission_resolved', key, requestId })
      return true
    }

    this.respond(entry.rpcId, { outcome: { outcome: 'selected', optionId } })
    this.emit({ type: 'permission_resolved', key, requestId })
    return true
  }

  async stop(key: string): Promise<void> {
    const state = this.activeKeys.get(key)
    if (state) {
      state.stopped = true
      this.notify('session/cancel', { sessionId: state.sessionId })
    }
    this.clearKeyPendingPerms(key, true)
  }

  private clearKeyPendingPerms(key: string, sendCancel = false): void {
    for (const [reqId, entry] of this.pendingPerms) {
      if (entry.key !== key) continue
      this.pendingPerms.delete(reqId)
      if (sendCancel) {
        this.respond(entry.rpcId, { outcome: { outcome: 'cancelled' } })
      }
      this.emit({ type: 'permission_resolved', key, requestId: reqId })
    }
  }

  shutdown(): void {
    if (this.proc) {
      try {
        this.proc.kill()
      } catch {
        // ignore
      }
      this.proc = null
      this.initPromise = null
    }
  }
}

function normalizeOptionKind(kind: unknown): PermissionOption['kind'] {
  if (
    kind === 'allow_once' ||
    kind === 'allow_always' ||
    kind === 'reject_once' ||
    kind === 'reject_always'
  ) {
    return kind
  }
  return 'allow_once'
}

function extractContentText(content: any): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(extractContentText).join('')
  }
  if (content.type === 'text' && typeof content.text === 'string') {
    return content.text
  }
  if (typeof content.text === 'string') return content.text
  return ''
}
