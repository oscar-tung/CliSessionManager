import type { ProviderId } from './types'

export interface ProviderSpec {
  id: ProviderId
  name: string
  defaultMode: string
  installHint: string
  resumeArgs: (sessionId: string) => string[]
  supportsAgentsCmd: boolean
  supportsPluginsCmd: boolean
}

export const ALL_PROVIDERS: readonly ProviderId[] = ['claude', 'agy', 'codex', 'opencode']

export const PROVIDERS: Record<ProviderId, ProviderSpec> = {
  claude: {
    id: 'claude',
    name: 'Claude Code',
    defaultMode: 'default',
    installHint: 'npm install -g @anthropic-ai/claude-code',
    resumeArgs: (id) => ['--resume', id],
    supportsAgentsCmd: true,
    supportsPluginsCmd: true
  },
  agy: {
    id: 'agy',
    name: 'Antigravity',
    defaultMode: 'default',
    installHint: '請安裝 Google Antigravity CLI 並確認 agy 已加入 PATH',
    resumeArgs: (id) => ['--conversation', id],
    supportsAgentsCmd: true,
    supportsPluginsCmd: true
  },
  codex: {
    id: 'codex',
    name: 'Codex',
    defaultMode: 'full-auto',
    installHint: 'npm install -g @openai/codex',
    resumeArgs: (id) => ['resume', id],
    supportsAgentsCmd: false,
    supportsPluginsCmd: false
  },
  opencode: {
    id: 'opencode',
    name: 'OpenCode',
    defaultMode: 'build',
    installHint: 'npm install -g opencode-ai',
    resumeArgs: (id) => ['-s', id],
    supportsAgentsCmd: false,
    supportsPluginsCmd: true
  }
}

export function providerName(p: ProviderId): string {
  return PROVIDERS[p].name
}

export function buildResumeCommandLine(p: ProviderId, sessionId?: string): string {
  if (!sessionId) return p
  return [p, ...PROVIDERS[p].resumeArgs(sessionId)].join(' ')
}
