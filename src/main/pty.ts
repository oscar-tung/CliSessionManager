import * as pty from '@lydell/node-pty'
import { homedir } from 'node:os'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { StartPtyOptions } from '../shared/types'
import { getShellEnv } from './shellEnv'

type Sender = (channel: string, ...args: unknown[]) => void

const SAFE = /^[0-9A-Za-z-]+$/

/**
 * On Windows, resolve `claude` / `agy` / `codex` to their real `.exe` (or `node.exe` + `.js`)
 * so we don't have to spawn an intermediate `cmd.exe /c`, which causes a brief console flash.
 */
function resolveWindowsCommand(
  bin: string,
  cliArgs: string[],
  env: NodeJS.ProcessEnv
): { file: string; args: string[] } {
  const pathVal = env.PATH || env.Path || process.env.PATH || ''
  const dirs = pathVal.split(';').map((d) => d.trim().replace(/^"|"$/g, '')).filter(Boolean)

  // 1. Prefer direct .exe on PATH (e.g. agy.exe)
  for (const dir of dirs) {
    const exe = join(dir, `${bin}.exe`)
    if (existsSync(exe)) return { file: exe, args: cliArgs }
  }

  // 2. Inspect .cmd shim on PATH (e.g. npm's claude.cmd / codex.cmd)
  for (const dir of dirs) {
    const cmd = join(dir, `${bin}.cmd`)
    if (!existsSync(cmd)) continue
    try {
      const content = readFileSync(cmd, 'utf8')
      const base = dirname(cmd)
      // Pattern A: "%dp0%\...\something.exe" %*
      const exeMatch = content.match(/"%(?:dp0|~dp0)%\\([^"]+\.exe)"/i)
      if (exeMatch) {
        const target = resolve(base, exeMatch[1])
        if (existsSync(target)) return { file: target, args: cliArgs }
      }
      // Pattern B: "%_prog%" "%dp0%\node_modules\...\cli.js" %*
      const jsMatch = content.match(/"%(?:dp0|~dp0)%\\([^"]+\.(?:m?js|cjs))"/i)
      if (jsMatch) {
        const script = resolve(base, jsMatch[1])
        if (existsSync(script)) {
          const localNode = join(base, 'node.exe')
          const nodeExe = existsSync(localNode) ? localNode : findExeOnPath('node.exe', dirs)
          if (nodeExe) return { file: nodeExe, args: [script, ...cliArgs] }
        }
      }
    } catch {
      /* fall through to cmd.exe */
    }
  }

  return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/c', bin, ...cliArgs] }
}

function findExeOnPath(name: string, dirs: string[]): string | null {
  for (const dir of dirs) {
    const full = join(dir, name)
    if (existsSync(full)) return full
  }
  return null
}

export class PtyManager {
  private terms = new Map<string, pty.IPty>()

  constructor(private send: Sender) {}

  async start(o: StartPtyOptions): Promise<void> {
    await this.kill(o.key)

    const cliArgs: string[] = []
    if (o.resumeId) {
      if (!SAFE.test(o.resumeId)) throw new Error('Invalid session id')
      if (o.provider === 'claude') cliArgs.push('--resume', o.resumeId)
      else if (o.provider === 'agy') cliArgs.push('--conversation', o.resumeId)
      else cliArgs.push('resume', o.resumeId)
    } else if (o.provider === 'claude' && o.newSessionId) {
      if (!SAFE.test(o.newSessionId)) throw new Error('Invalid session id')
      cliArgs.push('--session-id', o.newSessionId)
    }
    const bin = o.provider === 'claude' ? 'claude' : o.provider === 'agy' ? 'agy' : 'codex'
    const cwd = o.cwd && existsSync(o.cwd) ? o.cwd : homedir()
    const env = { ...(await getShellEnv()), TERM: 'xterm-256color', COLORTERM: 'truecolor' }

    let file: string
    let args: string[]
    if (process.platform === 'win32') {
      const resolved = resolveWindowsCommand(bin, cliArgs, env)
      file = resolved.file
      args = resolved.args
    } else {
      file = process.env.SHELL || '/bin/bash'
      args = ['-ilc', `exec ${bin} ${cliArgs.join(' ')}`]
    }

    const spawnOpts: pty.IWindowsPtyForkOptions = {
      name: 'xterm-256color',
      cols: Math.max(o.cols, 20),
      rows: Math.max(o.rows, 5),
      cwd,
      env: env as Record<string, string>,
      ...(process.platform === 'win32' ? { useConptyDll: true } : {})
    }
    const term = pty.spawn(file, args, spawnOpts)
    this.terms.set(o.key, term)
    term.onData((d) => this.send('pty:data', o.key, d))
    term.onExit(({ exitCode }) => {
      if (this.terms.get(o.key) === term) this.terms.delete(o.key)
      this.send('pty:exit', o.key, exitCode)
    })
  }

  write(key: string, data: string): void {
    this.terms.get(key)?.write(data)
  }

  resize(key: string, cols: number, rows: number): void {
    const t = this.terms.get(key)
    if (!t || cols < 2 || rows < 2) return
    try {
      t.resize(cols, rows)
    } catch {
      /* process may have exited */
    }
  }

  async kill(key: string): Promise<void> {
    const t = this.terms.get(key)
    if (!t) return
    this.terms.delete(key)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500)
      t.onExit(() => {
        clearTimeout(timer)
        resolve()
      })
      try {
        t.kill()
      } catch {
        clearTimeout(timer)
        resolve()
      }
    })
  }

  killAll(): void {
    for (const t of this.terms.values()) {
      try {
        t.kill()
      } catch {
        /* ignore */
      }
    }
    this.terms.clear()
  }
}
