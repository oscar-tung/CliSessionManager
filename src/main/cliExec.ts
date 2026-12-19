import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import type { McpRunResult, ProviderId } from '../shared/types'
import { resolveCliBinary } from './cliDetect'
import { getShellEnv } from './shellEnv'

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g

/** Run an official CLI binary with captured stdout/stderr (no shell, no console window). */
export async function execCliCapture(
  provider: ProviderId,
  args: string[],
  cwd?: string,
  timeoutMs = 45000
): Promise<McpRunResult> {
  const env = await getShellEnv()
  const resolved = resolveCliBinary(provider, env)
  if (!resolved) return { code: 127, output: `找不到 ${provider} CLI，請先安裝。` }
  const dir = cwd && existsSync(cwd) ? cwd : homedir()

  return new Promise((resolve) => {
    let out = ''
    let done = false
    const child = spawn(resolved.file, [...resolved.prefixArgs, ...args], {
      cwd: dir,
      env: { ...(env as NodeJS.ProcessEnv), NO_COLOR: '1', FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    const finish = (code: number) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, output: out.replace(ANSI, '').replace(/\r/g, '').trim() })
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      out += '\n（逾時）'
      finish(124)
    }, timeoutMs)
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => (out += d))
    child.stderr?.on('data', (d: string) => (out += d))
    child.on('error', (e) => {
      out += e.message
      finish(1)
    })
    child.on('close', (code) => finish(code ?? 0))
  })
}
