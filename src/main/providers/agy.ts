import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SessionInfo } from '../../shared/types'
import { resolveCliBinary } from '../cliDetect'
import { getShellEnv } from '../shellEnv'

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
