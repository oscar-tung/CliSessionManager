import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { ProviderId, SlashSkill } from '../shared/types'

/**
 * Built-in CLI slash commands per provider so typing `/` shows `/mode`, `/model`, `/effort`, `/clear`,
 * `/compact`, `/rename`, etc. alongside all discovered user & project Skills.
 */
const CORE_COMMANDS: Record<ProviderId, SlashSkill[]> = {
  claude: [
    { name: 'model', argsHint: '[model]', description: '切換或選擇此對話使用的模型', source: 'command' },
    { name: 'mode', argsHint: '[auto|acceptEdits|plan|dontAsk|bypassPermissions]', description: '切換執行與工具授權模式', source: 'command' },
    { name: 'effort', argsHint: '[low|medium|high|xhigh|max]', description: '調整模型的思考推理強度', source: 'command' },
    { name: 'mcp', argsHint: '[add|remove|get|list|login|logout ...]', description: '管理 MCP Servers（清單、狀態、驗證、移除）', source: 'command' },
    { name: 'plugins', argsHint: '[list|enable|disable|install ...]', description: '管理與啟用/停用 Plugins', source: 'command' },
    { name: 'usage', description: '檢視目前帳號方案與對話統計', source: 'command' },
    { name: 'status', description: '檢視目前 Session 狀態、目錄、模型與模式', source: 'command' },
    { name: 'doctor', description: '執行 Claude Code 環境健康檢查', source: 'command' },
    { name: 'agents', description: '列出目前可用或背景中的 Agents', source: 'command' },
    { name: 'skills', description: '瀏覽此專案與本機所有 Skills', source: 'command' },
    { name: 'config', description: '檢視 ~/.claude/settings.json 設定內容', source: 'command' },
    { name: 'copy', description: '複製最後一則 AI 回覆到剪貼簿', source: 'command' },
    { name: 'export', description: '將目前完整對話匯出成 Markdown 並複製', source: 'command' },
    { name: 'help', description: '顯示所有可用指令與快速鍵說明', source: 'command' },
    { name: 'compact', argsHint: '[instructions]', description: '壓縮並摘要目前對話上下文以釋放空間', source: 'command' },
    { name: 'clear', description: '清空畫面並在目前目錄開啟新對話', source: 'command' },
    { name: 'new', description: '在目前目錄開啟新對話', source: 'command' },
    { name: 'rename', argsHint: '<標題>', description: '重新命名目前對話標題', source: 'command' },
    { name: 'plan', argsHint: '[任務]', description: '切換至僅規劃模式或針對任務先做規劃', source: 'command' },
    { name: 'init', description: '分析專案並建立 CLAUDE.md 指引檔', source: 'command' },
    { name: 'code-review', description: '對目前變更執行程式碼審查', source: 'command' },
    { name: 'security-review', description: '檢查目前分支變更的安全性風險', source: 'command' },
    { name: 'simplify', description: '檢視並精簡剛修改的程式碼品質與效率', source: 'command' },
    { name: 'goal', argsHint: '<目標>', description: '長時徹底執行直到目標完全達成', source: 'command' },
    { name: 'ultrareview', description: '執行深度多代理程式碼審查', source: 'command' },
    { name: 'login', description: '登入或重新驗證帳號（開啟瀏覽器 OAuth / 登入精靈）', source: 'command' },
    { name: 'logout', description: '登出目前 CLI 帳號', source: 'command' },
    { name: 'terminal', description: '在系統原生終端機開啟並接續此對話', source: 'command' }
  ],
  agy: [
    { name: 'model', argsHint: '[model]', description: '切換模型或設定 Orchestrator（Planner + Executor）', source: 'command' },
    { name: 'mode', argsHint: '[auto|accept-edits|plan]', description: '切換 Agent 執行模式', source: 'command' },
    { name: 'effort', argsHint: '[low|medium|high|xhigh|max]', description: '調整模型的思考推理強度', source: 'command' },
    { name: 'mcp', argsHint: '[add|remove|list|enable|disable ...]', description: '管理 MCP Servers（清單、啟用/停用、移除）', source: 'command' },
    { name: 'plugins', argsHint: '[list|enable|disable|install ...]', description: '管理 Antigravity Plugins', source: 'command' },
    { name: 'usage', description: '檢視帳號模型剩餘額度（5 小時 / 每週配額）', source: 'command' },
    { name: 'status', description: '檢視目前 Session 狀態、目錄、模型與模式', source: 'command' },
    { name: 'doctor', description: '檢查 Antigravity CLI 連線與環境狀態', source: 'command' },
    { name: 'agents', description: '列出目前可用的 Agents', source: 'command' },
    { name: 'skills', description: '瀏覽此專案與內建所有 Skills', source: 'command' },
    { name: 'changelog', description: '檢視 Antigravity CLI 版本更新紀錄', source: 'command' },
    { name: 'config', description: '檢視 settings.json 設定內容', source: 'command' },
    { name: 'copy', description: '複製最後一則 AI 回覆到剪貼簿', source: 'command' },
    { name: 'export', description: '將目前完整對話匯出成 Markdown 並複製', source: 'command' },
    { name: 'help', description: '顯示所有可用指令與快速鍵說明', source: 'command' },
    { name: 'compact', argsHint: '[message]', description: '壓縮對話上下文釋放空間', source: 'command' },
    { name: 'clear', description: '清空畫面並在目前目錄開啟新對話', source: 'command' },
    { name: 'new', description: '在目前目錄開啟新對話', source: 'command' },
    { name: 'rename', argsHint: '<標題>', description: '重新命名目前對話標題', source: 'command' },
    { name: 'plan', argsHint: '[任務]', description: '複雜任務先進行逐步規劃再執行', source: 'command' },
    { name: 'goal', argsHint: '<目標>', description: '長時徹底執行直到目標完全達成', source: 'command' },
    { name: 'boost', argsHint: '<任務>', description: '深度思考、多角度驗證與嚴謹規劃', source: 'command' },
    { name: 'grill-me', argsHint: '[主題]', description: '透過互動問答對齊設計決策', source: 'command' },
    { name: 'teamwork', argsHint: '<專案>', description: '啟動多代理協作完成大型任務', source: 'command' },
    { name: 'learn', argsHint: '[說明]', description: '將這次修正經驗持久化記住供未來任務使用', source: 'command' },
    { name: 'schedule', argsHint: '<排程>', description: '建立定時或週期性執行的代理任務', source: 'command' },
    { name: 'browser', argsHint: '<任務>', description: '啟動瀏覽器操作與網頁互動任務', source: 'command' },
    { name: 'login', description: '登入或重新驗證帳號（開啟瀏覽器 OAuth / 登入精靈）', source: 'command' },
    { name: 'logout', description: '登出目前 CLI 帳號', source: 'command' },
    { name: 'terminal', description: '在系統原生終端機開啟並接續此對話', source: 'command' }
  ],
  codex: [
    { name: 'model', argsHint: '[model]', description: '切換或選擇此對話使用的模型', source: 'command' },
    { name: 'mode', argsHint: '[full-auto|default|bypass]', description: '切換 Codex 自動執行與沙盒模式', source: 'command' },
    { name: 'effort', argsHint: '[low|medium|high]', description: '調整模型的推理強度', source: 'command' },
    { name: 'mcp', argsHint: '[add|remove|get|list|login|logout ...]', description: '管理 MCP Servers', source: 'command' },
    { name: 'status', description: '檢視目前 Session 狀態、目錄、模型與模式', source: 'command' },
    { name: 'doctor', description: '檢查 Codex CLI 版本與設定狀態', source: 'command' },
    { name: 'skills', description: '瀏覽此專案與本機所有 Skills', source: 'command' },
    { name: 'config', description: '檢視 config.toml 設定內容', source: 'command' },
    { name: 'copy', description: '複製最後一則 AI 回覆到剪貼簿', source: 'command' },
    { name: 'export', description: '將目前完整對話匯出成 Markdown 並複製', source: 'command' },
    { name: 'help', description: '顯示所有可用指令與快速鍵說明', source: 'command' },
    { name: 'compact', description: '壓縮目前對話上下文', source: 'command' },
    { name: 'clear', description: '清空畫面並在目前目錄開啟新對話', source: 'command' },
    { name: 'new', description: '在目前目錄開啟新對話', source: 'command' },
    { name: 'rename', argsHint: '<標題>', description: '重新命名目前對話標題', source: 'command' },
    { name: 'review', description: '審查目前工作區的程式碼變更', source: 'command' },
    { name: 'login', description: '登入或重新驗證帳號（開啟瀏覽器 OAuth / 登入精靈）', source: 'command' },
    { name: 'logout', description: '登出目前 CLI 帳號', source: 'command' },
    { name: 'terminal', description: '在系統原生終端機開啟並接續此對話', source: 'command' }
  ],
  opencode: [
    { name: 'model', argsHint: '[model]', description: '切換或選擇此對話使用的模型', source: 'command' },
    { name: 'mode', argsHint: '[build|plan]', description: '切換 OpenCode 執行模式', source: 'command' },
    { name: 'mcp', argsHint: '[list|add|auth|logout]', description: '管理 MCP Servers', source: 'command' },
    { name: 'plugins', argsHint: '[list|add|update|remove]', description: '管理 OpenCode Plugins', source: 'command' },
    { name: 'usage', description: '檢視最近 7 天 OpenCode 使用統計', source: 'command' },
    { name: 'status', description: '檢視目前 Session 狀態、目錄、模型與模式', source: 'command' },
    { name: 'doctor', description: '檢查 OpenCode CLI 版本與環境狀態', source: 'command' },
    { name: 'skills', description: '瀏覽此專案與本機所有 Skills', source: 'command' },
    { name: 'config', description: '檢視 opencode.jsonc 設定內容', source: 'command' },
    { name: 'copy', description: '複製最後一則 AI 回覆到剪貼簿', source: 'command' },
    { name: 'export', description: '將目前完整對話匯出成 Markdown 並複製', source: 'command' },
    { name: 'help', description: '顯示所有可用指令與快速鍵說明', source: 'command' },
    { name: 'clear', description: '清空畫面並在目前目錄開啟新對話', source: 'command' },
    { name: 'new', description: '在目前目錄開啟新對話', source: 'command' },
    { name: 'rename', argsHint: '<標題>', description: '重新命名目前對話標題', source: 'command' },
    { name: 'plan', argsHint: '[任務]', description: '切換至唯讀規劃模式或針對任務先做規劃', source: 'command' },
    { name: 'login', description: '登入或重新驗證帳號（開啟瀏覽器 OAuth / 登入精靈）', source: 'command' },
    { name: 'logout', description: '登出目前 CLI 帳號', source: 'command' },
    { name: 'terminal', description: '在系統原生終端機開啟並接續此對話', source: 'command' }
  ]
}

export async function discoverSkills(provider: ProviderId, cwd?: string): Promise<SlashSkill[]> {
  const map = new Map<string, SlashSkill>()
  const add = (sk: SlashSkill) => {
    if (!sk.name || map.has(sk.name)) return
    map.set(sk.name, sk)
  }

  // 1. Core CLI slash commands (`/model`, `/mode`, `/effort`, `/clear`, `/compact`, etc.)
  for (const cmd of CORE_COMMANDS[provider]) add(cmd)

  const home = homedir()

  // 2. Project & user custom skills / commands
  if (provider === 'claude') {
    if (cwd) {
      await scanSkillsFolder(join(cwd, '.claude', 'skills'), 'project', add)
      await scanCommandsFolder(join(cwd, '.claude', 'commands'), 'project', add)
    }
    await scanSkillsFolder(join(home, '.claude', 'skills'), 'user', add)
    await scanCommandsFolder(join(home, '.claude', 'commands'), 'user', add)
    const syncedRoot = join(home, '.claude', 'skills', 'synced')
    try {
      const buckets = await fs.readdir(syncedRoot, { withFileTypes: true })
      for (const b of buckets) {
        if (!b.isDirectory() || b.name.startsWith('.')) continue
        await scanSkillsFolder(join(syncedRoot, b.name), 'builtin', add, 'anthropic-skills:')
      }
    } catch {
      /* no synced folder */
    }
  } else if (provider === 'agy') {
    if (cwd) {
      await scanSkillsFolder(join(cwd, '.agents', 'skills'), 'project', add)
      await scanSkillsFolder(join(cwd, '.gemini', 'skills'), 'project', add)
    }
    await scanSkillsFolder(join(home, '.gemini', 'antigravity-cli', 'skills'), 'user', add)
    await scanSkillsFolder(join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), 'builtin', add)
  } else if (provider === 'codex') {
    const codexHome = process.env.CODEX_HOME || join(home, '.codex')
    if (cwd) {
      await scanSkillsFolder(join(cwd, '.codex', 'skills'), 'project', add)
      await scanSkillsFolder(join(cwd, '.agents', 'skills'), 'project', add)
    }
    await scanSkillsFolder(join(codexHome, 'skills'), 'user', add)
  } else if (provider === 'opencode') {
    if (cwd) {
      await scanSkillsFolder(join(cwd, '.opencode', 'skills'), 'project', add)
      await scanSkillsFolder(join(cwd, '.agents', 'skills'), 'project', add)
    }
    await scanSkillsFolder(join(home, '.config', 'opencode', 'skills'), 'user', add)
  }

  const order: Record<SlashSkill['source'], number> = { command: 0, project: 1, user: 2, builtin: 3 }
  return [...map.values()].sort((a, b) => {
    if (order[a.source] !== order[b.source]) return order[a.source] - order[b.source]
    return 0
  })
}

async function scanSkillsFolder(
  dir: string,
  source: SlashSkill['source'],
  add: (sk: SlashSkill) => void,
  prefix = ''
): Promise<void> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'synced') continue
    const skillMd = join(dir, e.name, 'SKILL.md')
    try {
      const raw = await fs.readFile(skillMd, 'utf8')
      const meta = parseFrontmatter(raw)
      if (meta.disableSlash) continue
      const baseName = meta.name || e.name
      add({
        name: prefix && !baseName.includes(':') ? `${prefix}${baseName}` : baseName,
        description: meta.description,
        source
      })
    } catch {
      /* not a skill dir */
    }
  }
}

async function scanCommandsFolder(
  dir: string,
  source: SlashSkill['source'],
  add: (sk: SlashSkill) => void
): Promise<void> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.md') || e.name.startsWith('.')) continue
    const name = basename(e.name, '.md')
    try {
      const raw = await fs.readFile(join(dir, e.name), 'utf8')
      const meta = parseFrontmatter(raw)
      if (meta.disableSlash) continue
      add({
        name: meta.name || name,
        description: meta.description || firstParagraph(raw),
        source
      })
    } catch {
      add({ name, source })
    }
  }
}

function parseFrontmatter(raw: string): { name?: string; description?: string; disableSlash?: boolean } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!m) return {}
  const body = m[1]
  if (/^disable-slash-command:\s*true\b/m.test(body)) return { disableSlash: true }
  const nameMatch = body.match(/^name:\s*(.+)$/m)
  const name = nameMatch?.[1]?.trim().replace(/^['"]|['"]$/g, '')

  let description: string | undefined
  const singleDesc = body.match(/^description:\s*(?![>|])(.+)$/m)
  if (singleDesc) {
    description = singleDesc[1].trim().replace(/^['"]|['"]$/g, '')
  } else {
    const multiDesc = body.match(/^description:\s*[>|-]+\r?\n((?:[ \t]+.+\r?\n?)+)/m)
    if (multiDesc) {
      description = multiDesc[1]
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .join(' ')
    }
  }
  if (description && description.length > 110) description = description.slice(0, 109) + '…'
  return { name, description }
}

function firstParagraph(raw: string): string | undefined {
  const withoutFm = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  const line = withoutFm
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find(Boolean)
  if (!line) return undefined
  return line.length > 110 ? line.slice(0, 109) + '…' : line
}
