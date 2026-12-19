import type { ChatMessage, ProviderId } from '../shared/types'
import { loadAgyTranscript } from './providers/agy'
import { loadClaudeTranscript } from './providers/claude'
import { loadCodexTranscript } from './providers/codex'
import { loadOpencodeTranscript } from './providers/opencode'

export { summarizeToolArgs } from './toolSummary'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function loadSessionTranscript(
  provider: ProviderId,
  id: string
): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  // OpenCode uses non-UUID IDs (`ses_...`), so route before UUID validation
  if (provider === 'opencode') return loadOpencodeTranscript(id)
  if (!UUID.test(id)) return { messages: [] }
  if (provider === 'claude') return loadClaudeTranscript(id)
  if (provider === 'agy') return loadAgyTranscript(id)
  return loadCodexTranscript(id)
}
