import { ChildProcess, execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import type { AuthStatusInfo, McpRunResult, ProviderId } from '../shared/types'
import { resolveCliBinary } from './cliDetect'
import { execCliCapture } from './cliExec'
import { getShellEnv } from './shellEnv'
import { openCommandInSystemTerminal } from './terminal'

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
const activeLoginProcs = new Map<ProviderId, ChildProcess>()

export async function getAuthStatus(provider: ProviderId): Promise<AuthStatusInfo> {
  if (provider === 'claude') {
    const r = await execCliCapture('claude', ['auth', 'status'], undefined, 15000)
    try {
      const j = JSON.parse(r.output)
      const loggedIn = Boolean(j.loggedIn)
      const details: string[] = []
      if (j.orgName) details.push(`組織：${j.orgName}`)
      if (j.planTier || j.subscriptionType) details.push(`方案：${j.planTier || j.subscriptionType}`)
      if (j.loginExpiresAt) {
        details.push(`到期：${new Date(j.loginExpiresAt).toLocaleString('zh-TW')}`)
      }
      return {
        provider,
        loggedIn,
        account: typeof j.email === 'string' ? j.email : undefined,
        method: typeof j.authMethod === 'string' ? j.authMethod : undefined,
        detail: details.join(' · ') || undefined,
        raw: r.output
      }
    } catch {
      return {
        provider,
        loggedIn: r.code === 0 && /logged\s*in/i.test(r.output),
        raw: r.output
      }
    }
  }

  if (provider === 'agy') {
    const r = await execCliCapture('agy', ['login', '--status'], undefined, 15000)
    const m = r.output.match(/Signed in as\s+([^\s(]+)(?:\s*\(([^)]+)\))?/i)
    return {
      provider,
      loggedIn: r.code === 0,
      account: m?.[1],
      method: m?.[2],
      raw: r.output
    }
  }

  if (provider === 'opencode') {
    const r = await execCliCapture('opencode', ['auth', 'list'], undefined, 15000)
    const out = r.output.trim()
    const hasAuth =
      r.code === 0 && Boolean(out) && !/no (?:integrations|credentials|accounts)/i.test(out)
    return {
      provider,
      loggedIn: hasAuth,
      detail: hasAuth ? out : undefined,
      raw: r.output
    }
  }

  // Codex
  const r = await execCliCapture('codex', ['login', 'status'], undefined, 15000)
  return {
    provider,
    loggedIn: r.code === 0 && !/not logged in/i.test(r.output),
    raw: r.output
  }
}

export async function startCliLogin(
  provider: ProviderId,
  mode?: string,
  cwd?: string
): Promise<McpRunResult> {
  if (provider === 'opencode') {
    const extra = mode && /^[0-9A-Za-z._:@/-]+$/.test(mode) ? [mode] : []
    await openCommandInSystemTerminal('opencode', ['auth', 'login', ...extra], cwd)
    return {
      code: 0,
      output: '已在系統終端機開啟 OpenCode 登入精靈，完成後請點「重新檢查狀態」。'
    }
  }

  cancelCliLogin(provider)

  const env = await getShellEnv()
  const resolved = resolveCliBinary(provider, env)
  if (!resolved) {
    return { code: 127, output: `找不到 ${provider} CLI，請先安裝。` }
  }

  const args =
    provider === 'claude'
      ? ['auth', 'login', mode === 'console' ? '--console' : mode === 'sso' ? '--sso' : '--claudeai']
      : ['login']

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
    activeLoginProcs.set(provider, child)

    const finish = (code: number) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (activeLoginProcs.get(provider) === child) {
        activeLoginProcs.delete(provider)
      }
      resolve({ code, output: out.replace(ANSI, '').replace(/\r/g, '').trim() })
    }

    const timer = setTimeout(() => {
      cancelCliLogin(provider)
      out += '\n（登入逾時）'
      finish(124)
    }, 180_000)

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

export function cancelCliLogin(provider: ProviderId): void {
  const child = activeLoginProcs.get(provider)
  if (!child) return
  activeLoginProcs.delete(provider)
  if (process.platform === 'win32' && child.pid) {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
      /* ignore */
    })
  } else {
    try {
      child.kill('SIGTERM')
    } catch {
      /* ignore */
    }
  }
}

export async function logoutCli(provider: ProviderId, cwd?: string): Promise<McpRunResult> {
  if (provider === 'opencode') {
    await openCommandInSystemTerminal('opencode', ['auth', 'logout'], cwd)
    return { code: 0, output: '已在系統終端機開啟 OpenCode 登出選單。' }
  }
  const args = provider === 'claude' ? ['auth', 'logout'] : ['logout']
  return execCliCapture(provider, args, cwd, 20000)
}

export async function openAuthInTerminal(
  provider: ProviderId,
  action: 'login' | 'logout',
  extraArgs: string[] = [],
  cwd?: string
): Promise<void> {
  const baseArgs = provider === 'claude' || provider === 'opencode' ? ['auth', action] : [action]
  await openCommandInSystemTerminal(provider, [...baseArgs, ...extraArgs], cwd)
}
