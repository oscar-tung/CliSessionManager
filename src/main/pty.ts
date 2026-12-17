import * as pty from '@lydell/node-pty'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import type { StartPtyOptions } from '../shared/types'
import { getShellEnv } from './shellEnv'

type Sender = (channel: string, ...args: unknown[]) => void

const SAFE = /^[0-9A-Za-z-]+$/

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
      // cmd resolves .exe / .cmd shims via PATHEXT
      file = process.env.ComSpec || 'cmd.exe'
      args = ['/d', '/c', bin, ...cliArgs]
    } else {
      file = process.env.SHELL || '/bin/bash'
      args = ['-ilc', `exec ${bin} ${cliArgs.join(' ')}`]
    }

    const term = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: Math.max(o.cols, 20),
      rows: Math.max(o.rows, 5),
      cwd,
      env: env as Record<string, string>
    })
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
