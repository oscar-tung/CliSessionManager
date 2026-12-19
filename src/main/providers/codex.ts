import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { ChatMessage, SessionInfo } from '../../shared/types'
import { summarizeToolArgs } from '../toolSummary'

const UUID_EXACT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_TAIL = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i
const HEAD_BYTES = 512 * 1024

function sessionsRoot(): string {
  const base = process.env.CODEX_HOME || join(homedir(), '.codex')
  return join(base, 'sessions')
}

const cache = new Map<string, { mtimeMs: number; size: number; info: SessionInfo | null }>()
/** id -> absolute file path for fast deletion */
const fileIndex = new Map<string, string>()

async function collectJsonl(dir: string, out: string[]): Promise<void> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const full = join(dir, e.name)
    if (e.isDirectory()) {
      await collectJsonl(full, out)
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      out.push(full)
    }
  }
}

export async function listCodexSessions(): Promise<SessionInfo[]> {
  const root = sessionsRoot()
  const files: string[] = []
  await collectJsonl(root, files)
  if (files.length === 0) return []

  const results = await Promise.all(files.map((f) => readSession(f).catch(() => null)))
  return results
    .filter((s): s is SessionInfo => s !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

async function readSession(file: string): Promise<SessionInfo | null> {
  const stat = await fs.stat(file)
  const hit = cache.get(file)
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
    if (hit.info) fileIndex.set(hit.info.id, file)
    return hit.info
  }
  const info = await parseSession(file, stat)
  cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, info })
  if (info) fileIndex.set(info.id, file)
  return info
}

async function parseSession(
  file: string,
  stat: { size: number; mtimeMs: number }
): Promise<SessionInfo | null> {
  const fh = await fs.open(file, 'r')
  let head = ''
  try {
    const len = Math.min(stat.size, HEAD_BYTES)
    const buf = Buffer.alloc(len)
    await fh.read(buf, 0, len, 0)
    head = buf.toString('utf8')
  } finally {
    await fh.close()
  }

  let id = UUID_TAIL.exec(file)?.[1]
  let cwd: string | undefined
  let firstUser: string | undefined

  const lines = head.split('\n')
  const limit = stat.size > HEAD_BYTES ? lines.length - 1 : lines.length
  for (let i = 0; i < limit; i++) {
    const line = lines[i].trim()
    if (!line) continue
    let o: any
    try {
      o = JSON.parse(line)
    } catch {
      continue
    }
    if (o.type === 'session_meta' && o.payload) {
      if (typeof o.payload.id === 'string' && UUID_EXACT.test(o.payload.id)) id = o.payload.id
      if (!cwd && typeof o.payload.cwd === 'string') cwd = o.payload.cwd
    } else if (o.type === 'turn_context' && o.payload) {
      if (!cwd && typeof o.payload.cwd === 'string') cwd = o.payload.cwd
    } else if (!firstUser && o.type === 'event_msg' && o.payload?.type === 'user_message') {
      const txt = cleanUserText(o.payload.message ?? o.payload.text)
      if (txt) firstUser = txt
    } else if (
      !firstUser &&
      o.type === 'response_item' &&
      o.payload?.type === 'message' &&
      o.payload?.role === 'user'
    ) {
      const txt = extractContentText(o.payload.content)
      if (txt) firstUser = txt
    }
    if (id && cwd && firstUser) break
  }

  if (!id) return null
  return {
    id,
    provider: 'codex',
    title: oneLine(firstUser || '(untitled)'),
    cwd,
    updatedAt: stat.mtimeMs,
    sizeBytes: stat.size
  }
}

function extractContentText(content: unknown): string | undefined {
  if (typeof content === 'string') return cleanUserText(content)
  if (!Array.isArray(content)) return
  for (const part of content) {
    if (part && (part.type === 'input_text' || part.type === 'text') && typeof part.text === 'string') {
      const txt = cleanUserText(part.text)
      if (txt) return txt
    }
  }
}

function cleanUserText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return
  const t = raw.trim()
  if (
    !t ||
    t.startsWith('<environment_context') ||
    t.startsWith('<INSTRUCTIONS') ||
    t.startsWith('<user_instructions') ||
    t.startsWith('# AGENTS.md')
  ) {
    return
  }
  return t
}

function oneLine(s: string): string {
  const l = s.replace(/\s+/g, ' ').trim()
  return l.length > 120 ? l.slice(0, 117) + '…' : l
}

export async function deleteCodexSession(id: string): Promise<void> {
  if (!UUID_EXACT.test(id)) throw new Error('Invalid session id')
  const root = resolve(sessionsRoot())
  let target = fileIndex.get(id)
  if (!target) {
    const files: string[] = []
    await collectJsonl(root, files)
    target = files.find((f) => f.toLowerCase().endsWith(`${id.toLowerCase()}.jsonl`))
  }
  if (!target) throw new Error('Session file not found')
  const resolved = resolve(target)
  if (!resolved.startsWith(root + sep)) throw new Error('Invalid session path')
  await fs.rm(resolved, { force: true })
  cache.delete(resolved)
  fileIndex.delete(id)
}

export async function loadCodexTranscript(id: string): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  const files: string[] = []
  await collectJsonl(sessionsRoot(), files)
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
