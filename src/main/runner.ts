import { ChildProcess, execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import type { PermissionOption, ProviderId, SendPromptOptions, StreamEvent } from '../shared/types'
import { AcpClient } from './acpClient'
import { resolveCliBinary } from './cliDetect'
import { getShellEnv } from './shellEnv'
import { summarizeToolArgs } from './toolSummary'

const SAFE_ID = /^[0-9A-Za-z_-]+$/
const SAFE_TOKEN = /^[0-9A-Za-z._:-]+$/

type Emit = (ev: StreamEvent) => void

export class StreamRunner {
  private procs = new Map<string, ChildProcess>()
  private agyAcp: AcpClient
  private opencodeAcp: AcpClient
  private claudePerms = new Map<
    string,
    { key: string; child: ChildProcess; input: any; suggestions?: any[] }
  >()

  constructor(private emit: Emit) {
    this.agyAcp = new AcpClient('agy', ['acp', '--stdio'], emit)
    this.opencodeAcp = new AcpClient('opencode', ['acp'], emit)
  }

  async send(o: SendPromptOptions): Promise<void> {
    await this.stop(o.key)

    if (o.provider === 'agy') {
      return this.agyAcp.send(o)
    }
    if (o.provider === 'opencode') {
      return this.opencodeAcp.send(o)
    }

    const env = await getShellEnv()
    const resolved = resolveCliBinary(o.provider, env)
    if (!resolved) {
      this.emit({
        type: 'error',
        key: o.key,
        message: `找不到 ${o.provider} CLI，請先安裝並確認已加入 PATH。`
      })
      this.emit({ type: 'done', key: o.key, exitCode: 127 })
      return
    }

    const cwd = o.cwd && existsSync(o.cwd) ? o.cwd : homedir()
    const args = [...resolved.prefixArgs, ...buildCliArgs(o)]

    const child = spawn(resolved.file, args, {
      cwd,
      env: env as NodeJS.ProcessEnv,
      // Claude needs open stdin for stream-json input + bidirectional control_response; others ignore stdin
      stdio: [o.provider === 'claude' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.procs.set(o.key, child)

    if (o.provider === 'claude' && child.stdin && !child.stdin.destroyed) {
      child.stdin.write(
        JSON.stringify({ type: 'user', message: { role: 'user', content: o.prompt } }) + '\n'
      )
    }

    let stdoutBuf = ''
    let stderrBuf = ''
    // Track partial tool_use input JSON blocks for Claude stream_event
    const claudeBlocks = new Map<number, { type: string; id?: string; name?: string; json: string }>()

    const handleLine = (line: string) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let obj: any
      try {
        obj = JSON.parse(trimmed)
      } catch {
        return
      }
      if (o.provider === 'claude') this.parseClaudeEvent(o.key, obj, claudeBlocks, child)
      else this.parseCodexEvent(o.key, obj)
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdoutBuf += chunk
      let nl: number
      while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, nl)
        stdoutBuf = stdoutBuf.slice(nl + 1)
        handleLine(line)
      }
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderrBuf += chunk
    })

    child.on('error', (err) => {
      this.emit({ type: 'error', key: o.key, message: err.message })
    })

    child.on('close', (code) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf)
      const wasActive = this.procs.get(o.key) === child
      if (wasActive) this.procs.delete(o.key)
      this.clearClaudePerms(o.key)
      if (code && code !== 0 && wasActive) {
        const cleanErr = stderrBuf
          .split(/\r?\n/)
          .filter((l) => l.trim() && !l.includes('no stdin data received'))
          .join('\n')
          .trim()
        if (cleanErr) this.emit({ type: 'error', key: o.key, message: cleanErr })
      }
      this.emit({ type: 'done', key: o.key, exitCode: code ?? 0 })
    })
  }

  // ---------------------------------------------------------------- Claude stream-json parser
  private parseClaudeEvent(
    key: string,
    obj: any,
    blocks: Map<number, { type: string; id?: string; name?: string; json: string }>,
    child: ChildProcess
  ) {
    if (obj.type === 'control_request' && obj.request?.subtype === 'can_use_tool') {
      const requestId = String(obj.request_id || '')
      if (!requestId) return
      const req = obj.request
      const toolName = String(req.display_name || req.tool_name || 'tool')
      const detail =
        summarizeToolArgs(String(req.tool_name || toolName), req.input) ||
        (typeof req.input === 'string'
          ? req.input
          : req.input
            ? JSON.stringify(req.input, null, 2)
            : undefined)
      const rawTool = String(req.tool_name || '')
      const isEditTool =
        /^(Edit|Write|MultiEdit|NotebookEdit)$/i.test(rawTool) ||
        (Array.isArray(req.permission_suggestions) &&
          req.permission_suggestions.some((s: any) => s?.type === 'setMode' && s?.mode === 'acceptEdits'))

      const options: PermissionOption[] = [
        { optionId: 'allow', name: '允許一次', kind: 'allow_once' }
      ]
      if (isEditTool) {
        options.push({ optionId: '__accept_edits__', name: '允許並自動接受本對話編輯', kind: 'allow_always' })
      } else if (Array.isArray(req.permission_suggestions) && req.permission_suggestions.length > 0) {
        options.push({ optionId: 'allow_always', name: '總是允許', kind: 'allow_always' })
      }
      options.push({ optionId: 'deny', name: '拒絕', kind: 'reject_once' })

      this.claudePerms.set(requestId, {
        key,
        child,
        input: req.input ?? {},
        suggestions: Array.isArray(req.permission_suggestions) ? req.permission_suggestions : undefined
      })
      this.emit({
        type: 'permission_request',
        key,
        request: {
          requestId,
          toolName,
          title: String(req.description || toolName),
          detail,
          options
        }
      })
      return
    }
    if (obj.type === 'system' && obj.subtype === 'init') {
      this.emit({
        type: 'session',
        key,
        sessionId: obj.session_id,
        model: obj.model,
        skills: Array.isArray(obj.skills) ? obj.skills : Array.isArray(obj.slash_commands) ? obj.slash_commands : undefined
      })
      return
    }
    if (obj.type === 'stream_event' && obj.event) {
      const ev = obj.event
      if (ev.type === 'content_block_start' && ev.content_block) {
        const cb = ev.content_block
        blocks.set(ev.index, { type: cb.type, id: cb.id, name: cb.name, json: '' })
        if (cb.type === 'tool_use' && cb.name) {
          this.emit({ type: 'tool_start', key, id: cb.id || `t-${ev.index}`, name: cb.name })
        }
      } else if (ev.type === 'content_block_delta' && ev.delta) {
        if (ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string') {
          this.emit({ type: 'text_delta', key, delta: ev.delta.text })
        } else if (ev.delta.type === 'thinking_delta' && typeof ev.delta.thinking === 'string') {
          this.emit({ type: 'thinking_delta', key, delta: ev.delta.thinking })
        } else if (ev.delta.type === 'input_json_delta' && typeof ev.delta.partial_json === 'string') {
          const b = blocks.get(ev.index)
          if (b) b.json += ev.delta.partial_json
        }
      } else if (ev.type === 'content_block_stop') {
        const b = blocks.get(ev.index)
        if (b && b.type === 'tool_use' && b.name) {
          const summary = summarizeToolArgs(b.name, b.json)
          if (summary) {
            this.emit({ type: 'tool_start', key, id: b.id || `t-${ev.index}`, name: b.name, summary })
          }
          this.emit({ type: 'tool_done', key, id: b.id || `t-${ev.index}` })
        }
        blocks.delete(ev.index)
      }
      return
    }
    if (obj.type === 'user' && Array.isArray(obj.message?.content)) {
      for (const p of obj.message.content) {
        if (p?.type === 'tool_result' && p.tool_use_id) {
          this.emit({ type: 'tool_done', key, id: p.tool_use_id, isError: Boolean(p.is_error) })
        }
      }
      return
    }
    if (obj.type === 'result') {
      if (obj.session_id) this.emit({ type: 'session', key, sessionId: obj.session_id })
      if (obj.is_error && typeof obj.result === 'string') {
        this.emit({ type: 'error', key, message: obj.result })
      }
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.end()
      }
    }
  }

  // ---------------------------------------------------------------- Codex `--json` parser
  private parseCodexEvent(key: string, obj: any) {
    if (obj.type === 'thread.started' && obj.thread_id) {
      this.emit({ type: 'session', key, sessionId: obj.thread_id })
      return
    }
    if ((obj.type === 'item.started' || obj.type === 'item.updated' || obj.type === 'item.completed') && obj.item) {
      const it = obj.item
      const id = it.id || `cx-${it.type}`
      if (it.type === 'agent_message' && typeof it.text === 'string') {
        if (obj.type === 'item.completed') {
          this.emit({ type: 'replace_text', key, text: it.text })
        }
      } else if (it.type === 'reasoning' && typeof it.text === 'string') {
        if (obj.type === 'item.completed') {
          this.emit({ type: 'thinking_delta', key, delta: it.text + '\n' })
        }
      } else if (it.type === 'command_execution' || it.type === 'mcp_tool_call' || it.type === 'file_change') {
        const name = it.tool || it.type
        const summary = it.command || it.path || undefined
        this.emit({ type: 'tool_start', key, id, name, summary })
        if (obj.type === 'item.completed') {
          this.emit({ type: 'tool_done', key, id, isError: it.status === 'failed' || (it.exit_code ?? 0) !== 0 })
        }
      }
      return
    }
    if (obj.type === 'error' && obj.message) {
      this.emit({ type: 'error', key, message: String(obj.message) })
    }
  }

  replyPermission(key: string, requestId: string, optionId: string): boolean {
    if (this.agyAcp.replyPermission(key, requestId, optionId)) {
      return true
    }
    if (this.opencodeAcp.replyPermission(key, requestId, optionId)) {
      return true
    }
    const entry = this.claudePerms.get(requestId)
    if (!entry || entry.key !== key) return false
    this.claudePerms.delete(requestId)

    let response: Record<string, unknown>
    let switchedMode: string | undefined
    if (optionId === 'allow') {
      response = { behavior: 'allow', updatedInput: entry.input }
    } else if (optionId === '__accept_edits__') {
      switchedMode = 'acceptEdits'
      response = {
        behavior: 'allow',
        updatedInput: entry.input,
        updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]
      }
    } else if (optionId === 'allow_always') {
      response = {
        behavior: 'allow',
        updatedInput: entry.input,
        ...(entry.suggestions ? { updatedPermissions: entry.suggestions } : {})
      }
    } else {
      response = { behavior: 'deny', message: 'User denied tool permission' }
    }

    if (entry.child.stdin && !entry.child.stdin.destroyed) {
      entry.child.stdin.write(
        JSON.stringify({
          type: 'control_response',
          response: { subtype: 'success', request_id: requestId, response }
        }) + '\n'
      )
    }
    if (switchedMode) {
      this.emit({ type: 'mode_changed', key, mode: switchedMode })
    }
    this.emit({ type: 'permission_resolved', key, requestId })
    return true
  }

  private clearClaudePerms(key: string): void {
    for (const [reqId, entry] of this.claudePerms) {
      if (entry.key !== key) continue
      this.claudePerms.delete(reqId)
      this.emit({ type: 'permission_resolved', key, requestId: reqId })
    }
  }

  async stop(key: string): Promise<void> {
    await this.agyAcp.stop(key)
    await this.opencodeAcp.stop(key)
    this.clearClaudePerms(key)
    const child = this.procs.get(key)
    if (!child) return
    this.procs.delete(key)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500)
      child.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
      if (process.platform === 'win32' && child.pid) {
        execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
          clearTimeout(timer)
          resolve()
        })
      } else {
        try {
          child.kill('SIGTERM')
        } catch {
          clearTimeout(timer)
          resolve()
        }
      }
    })
  }

  resetProvider(provider: ProviderId): void {
    if (provider === 'agy') this.agyAcp.shutdown()
    else if (provider === 'opencode') this.opencodeAcp.shutdown()
  }

  stopAll(): void {
    this.agyAcp.shutdown()
    this.opencodeAcp.shutdown()
    for (const [k] of this.procs) {
      void this.stop(k)
    }
  }
}

function buildCliArgs(o: SendPromptOptions): string[] {
  if (o.provider === 'claude') {
    const args = [
      '-p',
      '--verbose',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--include-partial-messages',
      '--permission-prompt-tool',
      'stdio'
    ]
    if (o.resumeId && SAFE_ID.test(o.resumeId)) args.push('--resume', o.resumeId)
    else if (o.newSessionId && SAFE_ID.test(o.newSessionId)) args.push('--session-id', o.newSessionId)
    if (o.model && SAFE_TOKEN.test(o.model)) args.push('--model', o.model)
    if (o.mode && SAFE_TOKEN.test(o.mode)) args.push('--permission-mode', o.mode)
    if (o.effort && SAFE_TOKEN.test(o.effort)) args.push('--effort', o.effort)
    return args
  }

  // Codex CLI
  const args = ['exec', '--json']
  if (o.model && SAFE_TOKEN.test(o.model)) args.push('--model', o.model)
  if (o.mode === 'full-auto') args.push('--full-auto')
  else if (o.mode === 'bypass') args.push('--dangerously-bypass-approvals-and-sandbox')
  if (o.resumeId && SAFE_ID.test(o.resumeId)) {
    args.push('resume', o.resumeId, o.prompt)
  } else {
    args.push(o.prompt)
  }
  return args
}
