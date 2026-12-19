import { spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CliConfigInfo, McpRunResult, PluginInfo, ProviderId, UsageInfo, UsageQuotaRow } from '../shared/types'
import { resolveCliBinary } from './cliDetect'
import { getShellEnv } from './shellEnv'

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g

const ALLOWED_SUBCOMMANDS: Record<ProviderId, Set<string>> = {
  claude: new Set(['doctor', 'auth', 'plugin', 'plugins', 'agents', 'mcp', '--version']),
  agy: new Set(['usage', 'agent', 'agents', 'plugin', 'plugins', 'changelog', 'mcp', 'models', '--version']),
  codex: new Set(['mcp', '--version']),
  opencode: new Set(['mcp', 'plugin', 'models', 'stats', '--version'])
}

export async function runCliSubcommand(
  provider: ProviderId,
  args: string[],
  cwd?: string,
  timeoutMs = 45000
): Promise<McpRunResult> {
  const sub = args[0]
  if (!sub || !ALLOWED_SUBCOMMANDS[provider].has(sub)) {
    return { code: 1, output: `不支援的子指令：${sub || '(空)'}` }
  }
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

export async function listCliPlugins(
  provider: ProviderId,
  cwd?: string
): Promise<{ plugins: PluginInfo[]; raw: string; code: number }> {
  if (provider === 'codex') {
    return { plugins: [], raw: 'Codex CLI 目前不提供獨立 plugin 管理指令。', code: 0 }
  }
  const r = await runCliSubcommand(provider, ['plugin', 'list'], cwd)
  const plugins: PluginInfo[] = []
  const lines = r.output.split('\n')

  if (provider === 'claude') {
    let currentName: string | null = null
    for (const rawLine of lines) {
      const mName = rawLine.match(/^\s*[❯>]\s+(.+?)\s*$/)
      if (mName) {
        currentName = mName[1].trim()
        continue
      }
      const mStatus = rawLine.match(/^\s*Status:\s*(.+)$/i)
      if (mStatus && currentName) {
        const statusText = mStatus[1].trim()
        const enabled = /[✔✓]|enabled/i.test(statusText) && !/[✘✗]|disabled/i.test(statusText)
        plugins.push({ name: currentName, enabled, statusText })
        currentName = null
      }
    }
  } else {
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line || /^no plugins/i.test(line)) continue
      const cols = line.split(/\t|\s{2,}/).map((c) => c.trim()).filter(Boolean)
      if (cols.length >= 2 && !/^NAME$/i.test(cols[0])) {
        const statusText = cols[1]
        plugins.push({
          name: cols[0],
          enabled: !/disabled|off|✘|✗/i.test(statusText),
          statusText
        })
      }
    }
  }

  return { plugins, raw: r.output, code: r.code }
}

export async function getCliUsage(provider: ProviderId): Promise<UsageInfo> {
  if (provider === 'agy') {
    const r = await runCliSubcommand('agy', ['usage'])
    const quotas: UsageQuotaRow[] = []
    for (const rawLine of r.output.split('\n')) {
      const line = rawLine.trim()
      if (!line) continue
      const cols = line.split('\t').map((c) => c.trim())
      if (cols.length >= 3) {
        const pctMatch = cols[2].match(/^(\d+(?:\.\d+)?)%$/)
        quotas.push({
          group: cols[0],
          window: cols[1],
          percent: pctMatch ? Number(pctMatch[1]) : undefined,
          statusText: cols[2],
          resetAt: cols[3] || undefined
        })
      }
    }
    return { provider, quotas: quotas.length > 0 ? quotas : undefined, raw: r.output }
  }

  if (provider === 'claude') {
    const r = await runCliSubcommand('claude', ['auth', 'status'])
    try {
      const j = JSON.parse(r.output)
      const account: Record<string, string> = {}
      if (j.email) account['帳號'] = String(j.email)
      if (j.orgName) account['組織'] = String(j.orgName)
      if (j.subscriptionType || j.planTier) account['方案'] = String(j.planTier || j.subscriptionType)
      if (j.authMethod) account['登入方式'] = String(j.authMethod)
      if (j.loginExpiresAt) account['授權到期'] = new Date(j.loginExpiresAt).toLocaleString('zh-TW')
      return { provider, account, raw: r.output }
    } catch {
      return { provider, raw: r.output }
    }
  }

  if (provider === 'opencode') {
    const r = await runCliSubcommand('opencode', ['stats', '--days', '7'])
    return { provider, raw: r.output }
  }

  const r = await runCliSubcommand('codex', ['--version'])
  return { provider, raw: r.output }
}

export async function readCliConfig(provider: ProviderId): Promise<CliConfigInfo> {
  const home = homedir()
  let path: string
  if (provider === 'claude') {
    path = join(home, '.claude', 'settings.json')
  } else if (provider === 'agy') {
    path = join(home, '.gemini', 'antigravity-cli', 'settings.json')
  } else if (provider === 'opencode') {
    const jsonc = join(home, '.config', 'opencode', 'opencode.jsonc')
    path = existsSync(jsonc) ? jsonc : join(home, '.config', 'opencode', 'opencode.json')
  } else {
    path = join(process.env.CODEX_HOME || join(home, '.codex'), 'config.toml')
  }

  try {
    const raw = await fs.readFile(path, 'utf8')
    const redacted = raw
      .split(/\r?\n/)
      .map((line) => {
        if (/(?:token|secret|api[_-]?key|password)\s*[:=]/i.test(line)) {
          return line.replace(/([:=]\s*["']?)[^"',}\s]+(["']?)/i, '$1***REDACTED***$2')
        }
        return line
      })
      .join('\n')
    return { path, exists: true, content: redacted }
  } catch {
    return { path, exists: false, content: '' }
  }
}
