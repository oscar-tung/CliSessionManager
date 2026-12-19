import { existsSync, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ChatMessage, ProviderId, ToolCallItem } from '../shared/types'
import { OPENCODE_ID, opencodeDbPath } from './providers/opencode'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function loadSessionTranscript(
  provider: ProviderId,
  id: string
): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  if (provider === 'opencode') return loadOpencodeTranscript(id)
  if (!UUID.test(id)) return { messages: [] }
  if (provider === 'claude') return loadClaudeTranscript(id)
  if (provider === 'agy') return loadAgyTranscript(id)
  return loadCodexTranscript(id)
}

// ================================================================ Claude Code
async function loadClaudeTranscript(id: string): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  const root = join(homedir(), '.claude', 'projects')
  let dirs: string[]
  try {
    dirs = await fs.readdir(root)
  } catch {
    return { messages: [] }
  }
  let targetFile: string | null = null
  for (const d of dirs) {
    const f = resolve(root, d, `${id}.jsonl`)
    if (!f.startsWith(resolve(root) + sep)) continue
    try {
      await fs.access(f)
      targetFile = f
      break
    } catch {
      /* continue */
    }
  }
  if (!targetFile) return { messages: [] }

  const raw = await fs.readFile(targetFile, 'utf8')
  const messages: ChatMessage[] = []
  const msgByApiId = new Map<string, ChatMessage>()
  let cwd: string | undefined

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let o: any
    try {
      o = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!cwd && typeof o.cwd === 'string') cwd = o.cwd
    if (o.isSidechain || o.isMeta) continue

    if (o.type === 'user' && o.message?.role === 'user') {
      const content = o.message.content
      // Skip pure tool_result user turns (mark matching tool calls done instead)
      if (Array.isArray(content) && content.every((p: any) => p?.type === 'tool_result')) {
        for (const p of content) {
          markToolStatus(messages, p.tool_use_id, Boolean(p.is_error))
        }
        continue
      }
      const txt = extractClaudeUserText(content)
      if (!txt) continue
      messages.push({
        id: o.uuid || `u-${messages.length}`,
        role: 'user',
        text: txt,
        timestamp: o.timestamp ? new Date(o.timestamp).getTime() : undefined
      })
    } else if (o.type === 'assistant' && o.message?.role === 'assistant') {
      const apiId: string = o.message.id || o.uuid || `a-${messages.length}`
      let entry = msgByApiId.get(apiId)
      if (!entry) {
        entry = {
          id: apiId,
          role: 'assistant',
          text: '',
          model: o.message.model,
          timestamp: o.timestamp ? new Date(o.timestamp).getTime() : undefined,
          tools: []
        }
        msgByApiId.set(apiId, entry)
        messages.push(entry)
      }
      const parts = Array.isArray(o.message.content) ? o.message.content : []
      for (const p of parts) {
        if (!p) continue
        if (p.type === 'text' && typeof p.text === 'string' && p.text) {
          // Claude JSONL records each content block in separate assistant lines sharing message.id
          if (!entry.text) entry.text = p.text
          else if (!entry.text.endsWith(p.text)) entry.text += (entry.text ? '\n\n' : '') + p.text
        } else if (p.type === 'thinking' && typeof p.thinking === 'string' && p.thinking.trim()) {
          entry.thinking = (entry.thinking ? entry.thinking + '\n' : '') + p.thinking.trim()
        } else if (p.type === 'tool_use' && typeof p.name === 'string') {
          const tid = p.id || `${p.name}-${entry.tools!.length}`
          if (!entry.tools!.some((t) => t.id === tid)) {
            entry.tools!.push({
              id: tid,
              name: p.name,
              summary: summarizeToolArgs(p.name, p.input),
              status: 'done'
            })
          }
        }
      }
    }
  }

  const cleaned = messages.filter((m) => m.role === 'user' || m.text.trim() || (m.tools && m.tools.length > 0))
  return { messages: cleaned, cwd }
}

function extractClaudeUserText(content: unknown): string | undefined {
  let text = ''
  if (typeof content === 'string') {
    text = content
  } else if (Array.isArray(content)) {
    const texts = content
      .filter((p: any) => p?.type === 'text' && typeof p.text === 'string')
      .map((p: any) => p.text)
    text = texts.join('\n')
  }
  text = text.trim()
  if (!text || text.startsWith('<local-command') || text.startsWith('<command-name>') || text.startsWith('Caveat:')) {
    // Extract slash command invocation if wrapped in `<command-name>/foo</command-name>`
    const cmdMatch = text.match(/<command-name>([^<]+)<\/command-name>/)
    const argsMatch = text.match(/<command-args>([\s\S]*?)<\/command-args>/)
    if (cmdMatch) {
      return `${cmdMatch[1].trim()} ${(argsMatch?.[1] ?? '').trim()}`.trim()
    }
    return undefined
  }
  return text
}

function markToolStatus(messages: ChatMessage[], toolId: string | undefined, isError: boolean) {
  if (!toolId) return
  for (let i = messages.length - 1; i >= 0; i--) {
    const tools = messages[i].tools
    if (!tools) continue
    const hit = tools.find((t) => t.id === toolId)
    if (hit) {
      hit.status = isError ? 'error' : 'done'
      return
    }
  }
}

// ================================================================ Antigravity (agy)
function agyRootDir(): string {
  if (process.platform === 'win32') {
    return join(homedir(), '.gemini', 'antigravity-cli')
  }
  return join(homedir(), '.gemini', 'antigravity-cli')
}

async function loadAgyTranscript(id: string): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  const logsDir = join(agyRootDir(), 'brain', id, '.system_generated', 'logs')
  let raw = ''
  try {
    raw = await fs.readFile(join(logsDir, 'transcript.jsonl'), 'utf8')
  } catch {
    return { messages: [] }
  }

  const messages: ChatMessage[] = []
  let cwd: string | undefined
  let currentAssistant: ChatMessage | null = null

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let o: any
    try {
      o = JSON.parse(trimmed)
    } catch {
      continue
    }

    if (!cwd && typeof o.content === 'string') {
      const cwdMatch = o.content.match(/Command Working Directory:\s*([^\r\n<"]+)/)
      if (cwdMatch?.[1]) cwd = cwdMatch[1].trim().replace(/\\\\/g, '\\')
    }

    if (o.type === 'USER_INPUT' && o.source === 'USER_EXPLICIT' && typeof o.content === 'string') {
      const userReq = extractAgyUserRequest(o.content)
      if (!userReq) continue
      currentAssistant = null
      messages.push({
        id: `agy-u-${o.step_index ?? messages.length}`,
        role: 'user',
        text: userReq,
        timestamp: o.created_at ? new Date(o.created_at).getTime() : undefined
      })
    } else if (o.type === 'PLANNER_RESPONSE') {
      if (!currentAssistant) {
        currentAssistant = {
          id: `agy-a-${o.step_index ?? messages.length}`,
          role: 'assistant',
          text: '',
          model: o.model,
          timestamp: o.created_at ? new Date(o.created_at).getTime() : undefined,
          tools: []
        }
        messages.push(currentAssistant)
      }
      if (typeof o.thinking === 'string' && o.thinking.trim()) {
        currentAssistant.thinking =
          (currentAssistant.thinking ? currentAssistant.thinking + '\n' : '') + o.thinking.trim()
      }
      if (Array.isArray(o.tool_calls)) {
        for (const tc of o.tool_calls) {
          if (!tc?.name) continue
          currentAssistant.tools!.push({
            id: `${o.step_index}-${tc.name}-${currentAssistant.tools!.length}`,
            name: tc.name,
            summary: summarizeToolArgs(tc.name, tc.args),
            status: 'done'
          })
        }
      }
      if (typeof o.content === 'string' && o.content.trim()) {
        currentAssistant.text += (currentAssistant.text ? '\n\n' : '') + o.content.trim()
      }
    }
  }

  return {
    messages: messages.filter((m) => m.role === 'user' || m.text.trim() || (m.tools && m.tools.length > 0)),
    cwd
  }
}

function extractAgyUserRequest(raw: string): string | undefined {
  const matches = [...raw.matchAll(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/g)]
  if (matches.length > 0) {
    // When multiple <USER_REQUEST> tags appear in one turn, take the last (latest edited/submitted) or join them
    const last = matches[matches.length - 1][1]?.trim()
    return last || undefined
  }
  if (raw.includes('<SYSTEM_MESSAGE>')) return undefined
  const plain = raw.trim()
  return plain || undefined
}

// ================================================================ Codex CLI
async function collectJsonl(dir: string, out: string[]): Promise<void> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const full = join(dir, e.name)
    if (e.isDirectory()) await collectJsonl(full, out)
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(full)
  }
}

async function loadCodexTranscript(id: string): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  const base = process.env.CODEX_HOME || join(homedir(), '.codex')
  const root = join(base, 'sessions')
  const files: string[] = []
  await collectJsonl(root, files)
  const target = files.find((f) => f.toLowerCase().endsWith(`${id.toLowerCase()}.jsonl`))
  if (!target) return { messages: [] }

  const raw = await fs.readFile(target, 'utf8')
  const messages: ChatMessage[] = []
  let cwd: string | undefined
  let currentAssistant: ChatMessage | null = null

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let o: any
    try {
      o = JSON.parse(trimmed)
    } catch {
      continue
    }
    const ts = o.timestamp ? new Date(o.timestamp).getTime() : undefined
    if ((o.type === 'session_meta' || o.type === 'turn_context') && o.payload?.cwd && !cwd) {
      cwd = o.payload.cwd
    } else if (o.type === 'event_msg' && o.payload?.type === 'user_message') {
      const txt = (o.payload.message ?? o.payload.text ?? '').trim()
      if (!txt) continue
      currentAssistant = null
      messages.push({ id: `cx-u-${messages.length}`, role: 'user', text: txt, timestamp: ts })
    } else if (o.type === 'event_msg' && o.payload?.type === 'agent_message') {
      const txt = (o.payload.message ?? o.payload.text ?? '').trim()
      if (!txt) continue
      if (!currentAssistant) {
        currentAssistant = { id: `cx-a-${messages.length}`, role: 'assistant', text: txt, timestamp: ts, tools: [] }
        messages.push(currentAssistant)
      } else {
        currentAssistant.text += (currentAssistant.text ? '\n\n' : '') + txt
      }
    } else if (o.type === 'response_item' && o.payload?.type === 'function_call') {
      if (!currentAssistant) {
        currentAssistant = { id: `cx-a-${messages.length}`, role: 'assistant', text: '', timestamp: ts, tools: [] }
        messages.push(currentAssistant)
      }
      currentAssistant.tools!.push({
        id: o.payload.call_id || `tc-${currentAssistant.tools!.length}`,
        name: o.payload.name || 'tool',
        summary: summarizeToolArgs(o.payload.name || '', o.payload.arguments),
        status: 'done'
      })
    }
  }

  return {
    messages: messages.filter((m) => m.role === 'user' || m.text.trim() || (m.tools && m.tools.length > 0)),
    cwd
  }
}

// ================================================================ OpenCode
async function loadOpencodeTranscript(id: string): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  if (!OPENCODE_ID.test(id)) return { messages: [] }
  const dbPath = opencodeDbPath()
  if (!existsSync(dbPath)) return { messages: [] }

  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    let cwd: string | undefined
    try {
      const sRow = db.prepare('SELECT directory FROM session_v2 WHERE id = ?').get(id) as
        | { directory?: string }
        | undefined
      if (typeof sRow?.directory === 'string' && sRow.directory) cwd = sRow.directory
    } catch {
      /* ignore */
    }

    const msgRows = db
      .prepare('SELECT id, type, seq, time_created, data FROM session_message WHERE session_id = ? ORDER BY seq ASC, time_created ASC')
      .all(id) as Array<{ id: string; type: string; seq: number; time_created: number; data: string }>

    const partRows = db
      .prepare('SELECT message_id, ordinal, type, call_id, data FROM session_part WHERE session_id = ? ORDER BY time_created ASC, ordinal ASC')
      .all(id) as Array<{ message_id: string; ordinal: number; type: string; call_id: string | null; data: string }>

    const partsByMsg = new Map<string, typeof partRows>()
    for (const p of partRows) {
      const list = partsByMsg.get(p.message_id)
      if (list) list.push(p)
      else partsByMsg.set(p.message_id, [p])
    }

    const messages: ChatMessage[] = []
    for (const m of msgRows) {
      let data: any = {}
      try {
        data = JSON.parse(m.data)
      } catch {
        data = {}
      }
      const parts = partsByMsg.get(m.id) || []
      const ts = Number(m.time_created) || undefined

      if (m.type === 'user') {
        let text = typeof data.text === 'string' ? data.text : ''
        if (!text.trim()) {
          text = parts
            .filter((p) => p.type === 'text')
            .map((p) => {
              try {
                return JSON.parse(p.data)?.text || ''
              } catch {
                return ''
              }
            })
            .filter(Boolean)
            .join('\n')
        }
        if (text.trim()) {
          messages.push({ id: m.id, role: 'user', text, timestamp: ts })
        }
        continue
      }

      if (m.type === 'assistant') {
        const model = data.model?.id
          ? data.model.providerID
            ? `${data.model.providerID}/${data.model.id}`
            : String(data.model.id)
          : undefined
        let thinking = ''
        const textChunks: string[] = []
        const tools: ToolCallItem[] = []

        for (const part of parts) {
          let p: any = {}
          try {
            p = JSON.parse(part.data)
          } catch {
            continue
          }
          if (part.type === 'reasoning' && typeof p.text === 'string') {
            thinking += (thinking ? '\n' : '') + p.text
          } else if (part.type === 'text' && typeof p.text === 'string') {
            textChunks.push(p.text)
          } else if (part.type === 'tool') {
            const name = String(p.name || 'tool')
            const st = p.state?.status
            tools.push({
              id: String(p.id || part.call_id || `t-${part.ordinal}`),
              name,
              summary: summarizeToolArgs(name, p.state?.input),
              status: st === 'error' ? 'error' : st === 'running' ? 'running' : 'done'
            })
          }
        }

        const text = textChunks.join('')
        const prev = messages[messages.length - 1]
        if (prev && prev.role === 'assistant') {
          if (thinking) prev.thinking = prev.thinking ? `${prev.thinking}\n${thinking}` : thinking
          if (text) prev.text = prev.text ? `${prev.text}\n\n${text}` : text
          if (tools.length > 0) prev.tools = [...(prev.tools || []), ...tools]
          if (!prev.model && model) prev.model = model
        } else if (thinking || text.trim() || tools.length > 0) {
          messages.push({
            id: m.id,
            role: 'assistant',
            text,
            thinking: thinking || undefined,
            tools: tools.length > 0 ? tools : undefined,
            timestamp: ts,
            model
          })
        }
      }
    }

    return { messages, cwd }
  } finally {
    db.close()
  }
}

export function summarizeToolArgs(name: string, input: any): string | undefined {
  if (!input) return undefined
  let obj = input
  if (typeof input === 'string') {
    try {
      obj = JSON.parse(input)
    } catch {
      return oneLine(input, 80)
    }
  }
  if (typeof obj !== 'object') return undefined
  const candidate =
    obj.toolSummary ||
    obj.description ||
    obj.command ||
    obj.CommandLine ||
    obj.file_path ||
    obj.Path ||
    obj.path ||
    obj.pattern ||
    obj.query ||
    obj.url ||
    obj.Prompt
  if (typeof candidate === 'string' && candidate.trim()) {
    return oneLine(candidate.replace(/^"|"$/g, ''), 90)
  }
  const keys = Object.keys(obj)
  if (keys.length === 0) return undefined
  const firstVal = obj[keys[0]]
  if (typeof firstVal === 'string') return `${keys[0]}: ${oneLine(firstVal, 70)}`
  return undefined
}

function oneLine(s: string, max: number): string {
  const clean = s.replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}
