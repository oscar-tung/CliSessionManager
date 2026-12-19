import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { PROVIDERS } from '../shared/providers'
import type { ProviderId } from '../shared/types'
import { getShellEnv } from './shellEnv'

const SAFE_ID = /^[0-9A-Za-z_-]+$/
const SAFE_ARG = /^[0-9A-Za-z._:@/-]+$/

async function launchInSystemTerminal(cmdLine: string, cwd?: string): Promise<void> {
  const dir = cwd && existsSync(cwd) ? cwd : homedir()

  if (process.platform === 'win32') {
    const env = await getShellEnv()
    const pathDirs = (env.PATH || process.env.PATH || '').split(';')
    const hasWt = pathDirs.some((d) => existsSync(`${d.trim()}\\wt.exe`))
    if (hasWt) {
      spawn('wt.exe', ['-d', dir, 'cmd.exe', '/k', cmdLine], { detached: true, stdio: 'ignore' }).unref()
    } else {
      spawn('cmd.exe', ['/c', 'start', '""', '/d', dir, 'cmd.exe', '/k', cmdLine], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      }).unref()
    }
    return
  }

  if (process.platform === 'darwin') {
    const escapedDir = dir.replace(/'/g, "'\\''")
    const script = `tell application "Terminal"
  activate
  do script "cd '${escapedDir}' && ${cmdLine}"
end tell`
    spawn('osascript', ['-e', script], { detached: true, stdio: 'ignore' }).unref()
    return
  }

  // Linux: probe common desktop terminal emulators
  const env = await getShellEnv()
  const linuxTerms: [string, string[]][] = [
    ['x-terminal-emulator', ['-e', 'bash', '-ilc', `cd "${dir.replace(/"/g, '\\"')}" && ${cmdLine}; exec bash`]],
    ['gnome-terminal', ['--', 'bash', '-ilc', `cd "${dir.replace(/"/g, '\\"')}" && ${cmdLine}; exec bash`]],
    ['konsole', ['--workdir', dir, '-e', 'bash', '-ilc', `${cmdLine}; exec bash`]],
    ['xfce4-terminal', ['--working-directory', dir, '-e', `bash -ilc '${cmdLine}; exec bash'`]],
    ['xterm', ['-e', `cd "${dir.replace(/"/g, '\\"')}" && ${cmdLine}; exec bash`]]
  ]
  const pathDirs = (env.PATH || '/usr/bin:/bin').split(':')
  for (const [bin, tArgs] of linuxTerms) {
    if (pathDirs.some((d) => existsSync(`${d}/${bin}`))) {
      spawn(bin, tArgs, { cwd: dir, env: env as NodeJS.ProcessEnv, detached: true, stdio: 'ignore' }).unref()
      return
    }
  }
}

/**
 * Launch the session inside the user's native OS terminal (Windows Terminal / cmd, macOS Terminal, Linux terminal)
 * as an escape hatch for interactive TUI commands like `/doctor` or `/mcp`.
 */
export async function openInSystemTerminal(
  provider: ProviderId,
  resumeId?: string,
  cwd?: string
): Promise<void> {
  const safeResume = resumeId && SAFE_ID.test(resumeId) ? resumeId : undefined
  const cmdParts: string[] = [provider]
  if (safeResume) {
    cmdParts.push(...PROVIDERS[provider].resumeArgs(safeResume))
  }
  await launchInSystemTerminal(cmdParts.join(' '), cwd)
}

/** Launch an official CLI subcommand inside the user's native OS terminal. */
export async function openCommandInSystemTerminal(
  provider: ProviderId,
  args: string[],
  cwd?: string
): Promise<void> {
  const safeArgs = args.filter((a) => SAFE_ARG.test(a))
  await launchInSystemTerminal([provider, ...safeArgs].join(' '), cwd)
}
