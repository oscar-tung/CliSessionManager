import { execFile } from 'node:child_process'

let cached: NodeJS.ProcessEnv | null = null

/**
 * GUI apps on macOS/Linux don't inherit the user's login-shell PATH, so `claude` / `agy`
 * may not be found. Resolve the environment from an interactive login shell once.
 */
export async function getShellEnv(): Promise<NodeJS.ProcessEnv> {
  if (cached) return cached
  const base = cleanEnv(process.env)
  if (process.platform === 'win32') {
    cached = base
    return cached
  }
  const shell = process.env.SHELL || '/bin/bash'
  cached = await new Promise<NodeJS.ProcessEnv>((resolve) => {
    const marker = '__CSM_ENV__'
    execFile(
      shell,
      ['-ilc', `echo ${marker}; env; echo ${marker}`],
      { timeout: 8000, env: base, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout.includes(marker)) return resolve(base)
        const body = stdout.split(marker)[1] ?? ''
        const env: NodeJS.ProcessEnv = { ...base }
        for (const line of body.split('\n')) {
          const i = line.indexOf('=')
          if (i > 0) env[line.slice(0, i)] = line.slice(i + 1)
        }
        resolve(cleanEnv(env))
      }
    )
  })
  return cached
}

/** Remove variables that would confuse child CLIs when this app is launched from inside one. */
function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k.startsWith('ANTIGRAVITY_')) continue
    if (k.startsWith('ELECTRON_') || k === 'NODE_OPTIONS') continue
    out[k] = v
  }
  return out
}
