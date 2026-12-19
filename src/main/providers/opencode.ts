import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ChatMessage, SessionInfo, ToolCallItem } from '../../shared/types'
import { resolveCliBinary } from '../cliDetect'
import { getShellEnv } from '../shellEnv'
import { summarizeToolArgs } from '../toolSummary'

export const OPENCODE_ID = /^[0-9A-Za-z_-]{4,80}$/

export function opencodeDbPath(): string {
  if (process.env.XDG_DATA_HOME) {
    return join(process.env.XDG_DATA_HOME, 'opencode', 'opencode.db')
  }
  return join(homedir(), '.local', 'share', 'opencode', 'opencode.db')
}

export async function listOpencodeSessions(): Promise<SessionInfo[]> {
  const dbPath = opencodeDbPath()
  if (!existsSync(dbPath)) return []

  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    let rows: any[] = []
    try {
      rows = db
        .prepare(
          'SELECT id, title, directory, time_created, time_updated FROM session_v2 WHERE parent_id IS NULL AND time_archived IS NULL ORDER BY time_updated DESC'
        )
        .all()
    } catch {
      rows = db
        .prepare(
          'SELECT id, title, directory, time_created, time_updated FROM session WHERE parent_id IS NULL AND time_archived IS NULL ORDER BY time_updated DESC'
        )
        .all()
    }

    return rows.map((r) => ({
      id: String(r.id),
      provider: 'opencode',
      title: String(r.title || r.id),
      cwd: typeof r.directory === 'string' && r.directory ? r.directory : undefined,
      updatedAt: Number(r.time_updated || r.time_created || 0)
    }))
  } finally {
    db.close()
  }
}

export async function deleteOpencodeSession(id: string): Promise<void> {
  if (!OPENCODE_ID.test(id)) {
    throw new Error('Invalid OpenCode session ID')
  }
  const env = await getShellEnv()
  const resolved = resolveCliBinary('opencode', env)
  if (!resolved) {
    throw new Error('找不到 opencode CLI')
  }
  await new Promise<void>((resolve, reject) => {
    execFile(
      resolved.file,
      [...resolved.prefixArgs, 'session', 'delete', id],
      { env: env as NodeJS.ProcessEnv, windowsHide: true, timeout: 15000 },
      (err) => {
        if (err) reject(err)
        else resolve()
      }
    )
  })
}

export async function loadOpencodeTranscript(id: string): Promise<{ messages: ChatMessage[]; cwd?: string }> {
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
