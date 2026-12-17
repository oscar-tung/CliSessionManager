import { execFile } from 'node:child_process'
import type { SessionInfo } from '../../shared/types'
import { getShellEnv } from '../shellEnv'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// ID  SIZE  MODIFIED  STATUS  TITLE
const ROW =
  /^([0-9a-f-]{36})\s+([\d.]+)\s*([KMGT]?B)\s+(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\s+(\S+)\s*(.*)$/i
const UNIT: Record<string, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }

async function runAgy(args: string[]): Promise<string> {
  const env = await getShellEnv()
  return new Promise((resolve, reject) => {
    execFile(
      'agy',
      args,
      { env, timeout: 30000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, shell: process.platform === 'win32' },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message).trim()))
        else resolve(stdout)
      }
    )
  })
}

export async function listAgySessions(knownCwd: Record<string, string>): Promise<SessionInfo[]> {
  const out = await runAgy(['conversations', 'list', '--limit', '0', '--sort', 'age'])
  const sessions: SessionInfo[] = []
  for (const raw of out.split(/\r?\n/)) {
    const m = ROW.exec(raw.trim())
    if (!m) continue
    const [, id, size, unit, modified, status, title] = m
    const t = title.trim()
    sessions.push({
      id,
      provider: 'agy',
      title: !t || t === '(untitled)' ? '(untitled)' : t,
      cwd: knownCwd[id],
      updatedAt: new Date(modified.replace(' ', 'T')).getTime(),
      sizeBytes: Math.round(parseFloat(size) * (UNIT[unit.toUpperCase()] ?? 1)),
      status
    })
  }
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function deleteAgySession(id: string): Promise<void> {
  if (!UUID.test(id)) throw new Error('Invalid conversation id')
  await runAgy(['conversations', 'clean', '--yes', id])
}
