import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ChatMessage, SessionInfo } from '../../shared/types'
import { resolveCliBinary } from '../cliDetect'
import { getShellEnv } from '../shellEnv'
import { summarizeToolArgs } from '../toolSummary'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ROW =
  /^([0-9a-f-]{36})\s+([\d.]+)\s*([KMGT]?B)\s+(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\s+(\S+)\s*(.*)$/i
const UNIT: Record<string, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }

async function runAgy(args: string[]): Promise<string | null> {
  const env = await getShellEnv()
  const resolved = resolveCliBinary('agy', env)
  if (!resolved) return null
  return new Promise((resolve, reject) => {
    execFile(
      resolved.file,
      [...resolved.prefixArgs, ...args],
      { env, timeout: 30000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message).trim()))
        else resolve(stdout)
      }
    )
  })
}

export async function listAgySessions(knownCwd: Record<string, string>): Promise<SessionInfo[]> {
  const out = await runAgy(['conversations', 'list', '--limit', '0', '--sort', 'age'])
  if (out === null) return []
  const sessions: SessionInfo[] = []
  for (const raw of out.split(/\r?\n/)) {
    const m = ROW.exec(raw.trim())
    if (!m) continue
    const [, id, size, unit, modified, status, title] = m
    const t = title.trim()
    let cwd: string | undefined = knownCwd[id]
    if (!cwd) {
      cwd = await sniffAgyCwd(id)
    }
    sessions.push({
      id,
      provider: 'agy',
      title: !t || t === '(untitled)' ? '(untitled)' : t,
      cwd,
      updatedAt: new Date(modified.replace(' ', 'T')).getTime(),
      sizeBytes: Math.round(parseFloat(size) * (UNIT[unit.toUpperCase()] ?? 1)),
      status
    })
  }
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt)
}

const agyCwdCache = new Map<string, string>()
async function sniffAgyCwd(id: string): Promise<string | undefined> {
  if (agyCwdCache.has(id)) return agyCwdCache.get(id)
  const file = join(homedir(), '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl')
  try {
    const fh = await fs.open(file, 'r')
    try {
      const buf = Buffer.alloc(64 * 1024)
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
      const head = buf.toString('utf8', 0, bytesRead)
      const m = head.match(/Command Working Directory:\s*([^\r\n<"]+?)(?:\\n|\r|\n|<|")/)
      if (m?.[1]?.trim()) {
        const found = m[1].trim().replace(/\\\\/g, '\\')
        agyCwdCache.set(id, found)
        return found
      }
    } finally {
      await fh.close()
    }
  } catch {
    /* ignore */
  }
  return undefined
}

export async function deleteAgySession(id: string): Promise<void> {
  if (!UUID.test(id)) throw new Error('Invalid conversation id')
  const res = await runAgy(['conversations', 'clean', '--yes', id])
  if (res === null) throw new Error('Antigravity CLI (agy) 未安裝')
}

export async function loadAgyTranscript(id: string): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  const logsDir = join(homedir(), '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs')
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
    const last = matches[matches.length - 1][1]?.trim()
    return last || undefined
  }
  if (raw.includes('<SYSTEM_MESSAGE>')) return undefined
  const plain = raw.trim()
  return plain || undefined
}
