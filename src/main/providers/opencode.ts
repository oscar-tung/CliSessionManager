import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SessionInfo } from '../../shared/types'
import { resolveCliBinary } from '../cliDetect'
import { getShellEnv } from '../shellEnv'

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
