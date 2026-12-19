import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { ChatMessage, SessionInfo } from '../../shared/types'
import { summarizeToolArgs } from '../toolSummary'

const ROOT = join(homedir(), '.claude', 'projects')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEAD_BYTES = 512 * 1024
const TAIL_BYTES = 128 * 1024

export async function listClaudeSessions(): Promise<SessionInfo[]> {
  let dirs: string[]
  try {
    dirs = await fs.readdir(ROOT)
  } catch {
    return []
  }
  const tasks: Promise<SessionInfo | null>[] = []
  for (const d of dirs) {
    const dir = join(ROOT, d)
    let files: string[]
    try {
      files = await fs.readdir(dir)
    } catch {
      continue
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue
      const id = f.slice(0, -6)
      if (!UUID.test(id)) continue
      tasks.push(readSession(join(dir, f), id).catch(() => null))
    }
  }
  const all = await Promise.all(tasks)
  return all
    .filter((s): s is SessionInfo => s !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

async function readSession(file: string, id: string): Promise<SessionInfo | null> {
  const stat = await fs.stat(file)
  const hit = cache.get(file)
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.info
  const info = await parseSession(file, id, stat)
  cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, info })
  return info
}

const cache = new Map<string, { mtimeMs: number; size: number; info: SessionInfo | null }>()

async function parseSession(
  file: string,
  id: string,
  stat: { size: number; mtimeMs: number }
): Promise<SessionInfo | null> {
  const fh = await fs.open(file, 'r')
  let head = ''
  let tail = ''
  try {
    const headLen = Math.min(stat.size, HEAD_BYTES)
    const hb = Buffer.alloc(headLen)
    await fh.read(hb, 0, headLen, 0)
    head = hb.toString('utf8')
    if (stat.size > HEAD_BYTES) {
      const tailLen = Math.min(stat.size - HEAD_BYTES, TAIL_BYTES)
      const tb = Buffer.alloc(tailLen)
      await fh.read(tb, 0, tailLen, stat.size - tailLen)
      tail = tb.toString('utf8')
    }
  } finally {
    await fh.close()
  }

  let cwd: string | undefined
  let firstUser: string | undefined
  let explicitTitle: string | undefined

  const headTruncated = stat.size > HEAD_BYTES
  const scan = (text: string, isTail: boolean) => {
    const lines = text.split('\n')
    // head: last line may be cut; tail: first line may be cut
    const from = isTail ? 1 : 0
    const to = isTail ? lines.length : lines.length - (headTruncated ? 1 : 0)
    for (let i = from; i < to; i++) {
      const line = lines[i].trim()
      if (!line) continue
      let o: any
      try {
        o = JSON.parse(line)
      } catch {
        continue
      }
      if (!cwd && typeof o.cwd === 'string') cwd = o.cwd
      const t = extractTitle(o)
      if (t) explicitTitle = t // keep the latest
      if (!firstUser && o.type === 'user' && !o.isMeta && !o.isSidechain) {
        const txt = userText(o.message?.content)
        if (txt) firstUser = txt
      }
    }
  }
  scan(head, false)
  if (tail) scan(tail, true)

  if (!firstUser && !explicitTitle) return null // empty session (no prompt yet)

  return {
    id,
    provider: 'claude',
    title: oneLine(explicitTitle || firstUser || '(untitled)'),
    cwd,
    updatedAt: stat.mtimeMs,
    sizeBytes: stat.size
  }
}

function extractTitle(o: any): string | undefined {
  if (!o || typeof o.type !== 'string') return
  if (o.type === 'summary' && typeof o.summary === 'string') return o.summary
  if (!/title/i.test(o.type)) return
  for (const [k, v] of Object.entries(o)) {
    if (k !== 'type' && /title/i.test(k) && typeof v === 'string' && v.trim()) return v
  }
}

function userText(content: unknown): string | undefined {
  let text: string | undefined
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    const part = content.find((p: any) => p?.type === 'text' && typeof p.text === 'string')
    text = (part as any)?.text
  }
  if (!text) return
  text = text.trim()
  if (!text || text.startsWith('<') || text.startsWith('Caveat:')) return
  return text
}

function oneLine(s: string): string {
  const l = s.replace(/\s+/g, ' ').trim()
  return l.length > 120 ? l.slice(0, 117) + '…' : l
}

export async function deleteClaudeSession(id: string): Promise<void> {
  if (!UUID.test(id)) throw new Error('Invalid session id')
  const dirs = await fs.readdir(ROOT)
  for (const d of dirs) {
    const file = resolve(ROOT, d, `${id}.jsonl`)
    if (!file.startsWith(resolve(ROOT) + sep)) continue
    try {
      await fs.access(file)
    } catch {
      continue
    }
    await fs.rm(file, { force: true })
    cache.delete(file)
    // sidecar folder (subagent transcripts / tool results) if present
    await fs.rm(resolve(ROOT, d, id), { recursive: true, force: true })
    return
  }
  throw new Error('Session file not found')
}

export async function loadClaudeTranscript(id: string): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  let dirs: string[]
  try {
    dirs = await fs.readdir(ROOT)
  } catch {
    return { messages: [] }
  }
  let targetFile: string | null = null
  for (const d of dirs) {
    const f = resolve(ROOT, d, `${id}.jsonl`)
    if (!f.startsWith(resolve(ROOT) + sep)) continue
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
