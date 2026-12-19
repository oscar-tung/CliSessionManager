import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ModeOption, ModelOption, OrchestratorConfig, ProviderCapabilities, ProviderId } from '../shared/types'
import { resolveCliBinary } from './cliDetect'
import { getShellEnv } from './shellEnv'

const CLAUDE_MODES: ModeOption[] = [
  { id: 'default', name: 'default', description: '一般操作可執行，修改檔案或危險指令前先詢問' },
  { id: 'auto', name: 'auto', description: '自動判斷安全操作，高風險再詢問' },
  { id: 'acceptEdits', name: 'acceptEdits', description: '自動允許檔案編輯' },
  { id: 'plan', name: 'plan', description: '僅分析與規劃，不實際修改檔案或執行指令' },
  { id: 'dontAsk', name: 'dontAsk', description: '不跳授權提示（需授權的操作自動拒絕）' },
  { id: 'bypassPermissions', name: 'bypassPermissions', description: '允許所有工具操作不詢問' }
]

const AGY_MODES: ModeOption[] = [
  { id: 'default', name: 'default', description: '執行指令與高風險操作前先詢問權限' },
  { id: 'auto', name: 'auto', description: '自動執行工具與程式碼修改' },
  { id: 'accept-edits', name: 'accept-edits', description: '自動接受檔案編輯' },
  { id: 'plan', name: 'plan', description: '先進行調查與規劃，不直接修改' }
]

const CODEX_MODES: ModeOption[] = [
  { id: 'full-auto', name: 'full-auto', description: '沙盒內自動執行編輯與指令' },
  { id: 'default', name: 'default', description: '使用 Codex 設定檔預設模式' },
  { id: 'bypass', name: 'bypass', description: '跳過所有核准與沙盒限制' }
]

const OPENCODE_MODES: ModeOption[] = [
  { id: 'build', name: 'build', description: '預設代理，依權限設定執行工具與修改程式碼' },
  { id: 'plan', name: 'plan', description: '唯讀規劃模式，先分析與規劃不直接修改檔案' }
]

export async function getProviderCapabilities(provider: ProviderId): Promise<ProviderCapabilities> {
  if (provider === 'claude') return loadClaudeCapabilities()
  if (provider === 'agy') return loadAgyCapabilities()
  if (provider === 'opencode') return loadOpencodeCapabilities()
  return loadCodexCapabilities()
}

// ================================================================ Claude Code (reads ~/.claude/cache/model-catalog + settings.json)
async function loadClaudeCapabilities(): Promise<ProviderCapabilities> {
  const home = homedir()
  let defaultModel: string | undefined
  let defaultMode: string | undefined = 'default'
  let defaultEffort: string | undefined

  try {
    const settings = JSON.parse(await fs.readFile(join(home, '.claude', 'settings.json'), 'utf8'))
    if (typeof settings.model === 'string') defaultModel = settings.model
    if (typeof settings.defaultMode === 'string') defaultMode = settings.defaultMode
  } catch {
    /* ignore */
  }

  const models: ModelOption[] = []
  const seen = new Set<string>()
  const catalogDir = join(home, '.claude', 'cache', 'model-catalog')

  try {
    const files = await fs.readdir(catalogDir)
    // Prefer newest `-cc.json` (Claude Code surface), then `-ccd.json`
    const jsonFiles = files.filter((f) => f.endsWith('-cc.json') || f.endsWith('-ccd.json'))
    const scored: { file: string; fetchedAt: number; isCc: boolean }[] = []
    for (const f of jsonFiles) {
      try {
        const raw = JSON.parse(await fs.readFile(join(catalogDir, f), 'utf8'))
        scored.push({ file: f, fetchedAt: Number(raw.fetchedAt) || 0, isCc: f.endsWith('-cc.json') })
      } catch {
        /* ignore */
      }
    }
    scored.sort((a, b) => b.fetchedAt - a.fetchedAt || Number(b.isCc) - Number(a.isCc))

    for (const item of scored) {
      const raw = JSON.parse(await fs.readFile(join(catalogDir, item.file), 'utf8'))
      const list = raw?.catalog?.config?.models
      const stateModel = raw?.catalog?.state?.model
      if (!defaultModel && typeof stateModel === 'string') defaultModel = stateModel
      if (!defaultEffort && typeof raw?.catalog?.state?.thinking?.effort === 'string') {
        defaultEffort = raw.catalog.state.thinking.effort
      }
      if (!Array.isArray(list)) continue
      for (const m of list) {
        if (!m?.id || seen.has(m.id)) continue
        seen.add(m.id)
        const efforts =
          m.thinking?.type === 'effort' && Array.isArray(m.thinking.effort_options)
            ? m.thinking.effort_options.map((e: any) => String(e.id)).filter(Boolean)
            : undefined
        const defEff =
          m.thinking?.effort_options?.find((e: any) => e?.admin_default || e?.badge?.message === 'Default')?.id ||
          undefined
        models.push({
          id: String(m.id),
          name: String(m.name || m.id),
          description: typeof m.description === 'string' ? m.description : undefined,
          efforts,
          defaultEffort: defEff
        })
      }
    }
  } catch {
    /* fallback below */
  }

  if (models.length === 0) {
    models.push(
      { id: 'opus', name: 'Claude Opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'sonnet', name: 'Claude Sonnet', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'haiku', name: 'Claude Haiku' }
    )
  }

  return {
    provider: 'claude',
    defaultModel,
    defaultMode,
    defaultEffort,
    models,
    modes: CLAUDE_MODES
  }
}

// ================================================================ Antigravity (`agy`)
const EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
let cachedAgyLiveModels: { at: number; models: ModelOption[] } | null = null

async function fetchAgyLiveModels(): Promise<ModelOption[]> {
  if (cachedAgyLiveModels && Date.now() - cachedAgyLiveModels.at < 5 * 60 * 1000) {
    return cachedAgyLiveModels.models
  }
  const env = await getShellEnv()
  const resolved = resolveCliBinary('agy', env)
  if (!resolved) return []

  const stdout = await new Promise<string>((resolve) => {
    execFile(
      resolved.file,
      [...resolved.prefixArgs, 'models'],
      { env: env as NodeJS.ProcessEnv, timeout: 6000, windowsHide: true },
      (err, out) => resolve(err ? '' : out || '')
    )
  })
  if (!stdout.trim()) return []

  const grouped = new Map<string, { id: string; name: string; efforts: Set<string> }>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || !line.includes('\t')) continue
    const [rawId, rawLabel] = line.split('\t').map((s) => s.trim())
    if (!rawId || !rawLabel) continue

    const idEff = rawId.match(/^(.*)-(none|low|medium|high|xhigh|max)$/i)
    const lblEff = rawLabel.match(/^(.*?)\s*\((None|Low|Medium|High|XHigh|Extra|Max)\)\s*$/i)
    if (idEff && lblEff) {
      const baseId = idEff[1]
      const eff = idEff[2].toLowerCase()
      const baseName = lblEff[1].trim()
      if (!grouped.has(baseId)) {
        grouped.set(baseId, { id: baseId, name: baseName, efforts: new Set() })
      }
      grouped.get(baseId)!.efforts.add(eff)
    } else {
      if (!grouped.has(rawId)) {
        grouped.set(rawId, { id: rawId, name: rawLabel, efforts: new Set() })
      }
    }
  }

  const models: ModelOption[] = []
  for (const g of grouped.values()) {
    const efforts = EFFORT_ORDER.filter((e) => g.efforts.has(e))
    models.push({
      id: g.id,
      name: g.name,
      efforts: efforts.length > 0 ? efforts : undefined,
      defaultEffort: efforts.includes('medium') ? 'medium' : efforts[0]
    })
  }
  if (models.length > 0) {
    cachedAgyLiveModels = { at: Date.now(), models }
  }
  return models
}

function defaultOrchEffort(efforts?: string[]): string {
  if (!efforts || efforts.length === 0) return ''
  return efforts.includes('high') ? 'high' : efforts[efforts.length - 1]
}

function parseAgyRoleSpec(
  raw: string | undefined,
  candidates: ModelOption[]
): { model: string; effort: string } | null {
  if (!raw || !raw.trim() || candidates.length === 0) return null
  const s = raw.trim()
  let base = s
  let effort = ''

  const lblEff = s.match(/^(.*?)\s*\((None|Low|Medium|High|XHigh|Extra|Max)\)\s*$/i)
  if (lblEff) {
    base = lblEff[1].trim()
    const e = lblEff[2].toLowerCase()
    effort = e === 'extra' ? 'xhigh' : e
  } else {
    const idEff = s.match(/^(.*)-(none|low|medium|high|xhigh|max)$/i)
    if (idEff) {
      base = idEff[1].trim()
      effort = idEff[2].toLowerCase()
    }
  }

  const cand = candidates.find(
    (c) => c.id.toLowerCase() === base.toLowerCase() || c.name.toLowerCase() === base.toLowerCase()
  )
  if (!cand) return null
  const eff =
    effort && cand.efforts?.includes(effort) ? effort : defaultOrchEffort(cand.efforts)
  return { model: cand.id, effort: eff }
}

async function loadAgyCapabilities(): Promise<ProviderCapabilities> {
  const home = homedir()
  const agyDir = join(home, '.gemini', 'antigravity-cli')
  let defaultModel: string | undefined
  let defaultMode = 'default'
  let defaultEffort: string | undefined
  let rawSettingsModel = ''
  let rawOrchPlanner: string | undefined
  let rawOrchExecutor: string | undefined

  try {
    const settings = JSON.parse(await fs.readFile(join(agyDir, 'settings.json'), 'utf8'))
    if (typeof settings.model === 'string' && settings.model.trim()) {
      rawSettingsModel = settings.model.trim()
      const parsed = parseAgyModelLabel(rawSettingsModel)
      defaultModel = parsed.modelLabel
      if (parsed.effort) defaultEffort = parsed.effort
    }
    if (typeof settings.mode === 'string' && settings.mode.trim()) {
      defaultMode = settings.mode.trim()
    }
    if (typeof settings.orchestrator?.planner === 'string') {
      rawOrchPlanner = settings.orchestrator.planner
    }
    if (typeof settings.orchestrator?.executor === 'string') {
      rawOrchExecutor = settings.orchestrator.executor
    }
  } catch {
    /* ignore */
  }

  const map = new Map<string, ModelOption>()
  const addModel = (m: ModelOption) => {
    if (!map.has(m.id)) map.set(m.id, m)
  }

  // 1) Prefer live `agy models` output directly from the user's account
  const liveModels = await fetchAgyLiveModels()
  for (const m of liveModels) addModel(m)

  // 2) Fallback known Antigravity models if `agy` is offline or not signed in
  if (map.size === 0) {
    const fallback: ModelOption[] = [
      {
        id: 'gemini-4-neon',
        name: 'Gemini 4 Neon',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium'
      },
      {
        id: 'gemini-4-carbon',
        name: 'Gemini 4 Carbon',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium'
      },
      {
        id: 'gemini-4-hydrogen',
        name: 'Gemini 4 Hydrogen',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium'
      },
      { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
      { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
      {
        id: 'claude-opus-5-5',
        name: 'Claude Opus 5.5',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium'
      },
      {
        id: 'claude-sonnet-5-5',
        name: 'Claude Sonnet 5.5',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium'
      }
    ]
    for (const k of fallback) addModel(k)
  }

  // 3) Also harvest any custom model IDs used in local agy transcripts (skip orchestrator variants)
  try {
    const brainDir = join(agyDir, 'brain')
    const convs = await fs.readdir(brainDir)
    for (const cid of convs.slice(0, 15)) {
      try {
        const tf = join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl')
        const fh = await fs.open(tf, 'r')
        try {
          const buf = Buffer.alloc(64 * 1024)
          const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
          const text = buf.toString('utf8', 0, bytesRead)
          for (const m of text.matchAll(/"model":"([^"]+)"/g)) {
            const rawId = m[1]
            if (rawId.startsWith('gemini-pro-orchestrator')) continue
            const baseId = rawId.replace(/-(none|low|medium|high|xhigh|max)$/i, '')
            if (baseId.startsWith('gemini-pro-orchestrator')) continue
            if (!map.has(baseId) && !map.has(rawId)) {
              addModel({
                id: baseId,
                name: baseId,
                efforts: ['low', 'medium', 'high', 'xhigh']
              })
            }
          }
        } finally {
          await fh.close()
        }
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }

  // 4) Group `gemini-pro-orchestrator*` into a single Orchestrator option with Planner + Executor roles
  const allEntries = [...map.values()]
  const orchIds = allEntries.filter((m) => m.id.startsWith('gemini-pro-orchestrator')).map((m) => m.id)
  const regularModels = allEntries.filter((m) => !m.id.startsWith('gemini-pro-orchestrator'))

  let orchestrator: OrchestratorConfig | undefined
  const finalModels: ModelOption[] = []

  if (orchIds.length > 0 && regularModels.length > 0) {
    const baseModelId = orchIds.includes('gemini-pro-orchestrator') ? 'gemini-pro-orchestrator' : orchIds[0]
    const pickOrdered = (preferredIds: string[]) => {
      const picked = preferredIds
        .map((id) => regularModels.find((m) => m.id === id))
        .filter((m): m is ModelOption => Boolean(m))
      return picked.length > 0 ? picked : regularModels
    }
    const planners = pickOrdered(['gemini-4-neon', 'gemini-4-carbon', 'claude-opus-5-5'])
    const executors = pickOrdered(['gemini-4-hydrogen', 'gemini-4-neon', 'claude-sonnet-5-5'])

    let defPlanner = parseAgyRoleSpec(rawOrchPlanner, planners)
    if (!defPlanner) {
      if (/\(Carbon\)/i.test(rawSettingsModel)) {
        const carb = planners.find((m) => m.id === 'gemini-4-carbon')
        if (carb) defPlanner = { model: carb.id, effort: defaultOrchEffort(carb.efforts) }
      }
      if (!defPlanner) {
        defPlanner = { model: planners[0].id, effort: defaultOrchEffort(planners[0].efforts) }
      }
    }

    const defExecutor = parseAgyRoleSpec(rawOrchExecutor, executors) ?? {
      model: executors[0].id,
      effort: defaultOrchEffort(executors[0].efforts)
    }

    orchestrator = {
      baseModelId,
      planners,
      executors,
      defaults: {
        plannerModel: defPlanner.model,
        plannerEffort: defPlanner.effort,
        executorModel: defExecutor.model,
        executorEffort: defExecutor.effort
      }
    }

    finalModels.push({
      id: 'orchestrator',
      name: 'Orchestrator',
      description: '規劃 (Planner) + 執行 (Executor) 雙模型協作',
      isOrchestrator: true
    })

    if (/^(?:orchestrator|gemini-pro-orchestrator)/i.test(rawSettingsModel)) {
      defaultModel = 'Orchestrator'
      defaultEffort = undefined
    }
  }

  finalModels.push(...regularModels)

  return {
    provider: 'agy',
    defaultModel,
    defaultMode,
    defaultEffort,
    models: finalModels,
    modes: AGY_MODES,
    orchestrator
  }
}

function parseAgyModelLabel(label: string): { modelLabel: string; effort?: string } {
  const effMatch = label.match(/\((None|Low|Medium|High|Extra|Max)\)\s*$/i)
  const effortMap: Record<string, string> = {
    none: 'none',
    low: 'low',
    medium: 'medium',
    high: 'high',
    extra: 'xhigh',
    max: 'max'
  }
  const effort = effMatch ? effortMap[effMatch[1].toLowerCase()] : undefined
  const clean = label.replace(/\s*\([^)]+\)\s*$/, '').trim()
  return { modelLabel: clean, effort }
}

// ================================================================ Codex CLI
async function loadCodexCapabilities(): Promise<ProviderCapabilities> {
  const home = homedir()
  const codexHome = process.env.CODEX_HOME || join(home, '.codex')
  let defaultModel: string | undefined
  let defaultEffort: string | undefined

  try {
    const toml = await fs.readFile(join(codexHome, 'config.toml'), 'utf8')
    const mm = toml.match(/^\s*model\s*=\s*["']([^"']+)["']/m)
    if (mm?.[1]) defaultModel = mm[1].trim()
    const em = toml.match(/^\s*model_reasoning_effort\s*=\s*["']([^"']+)["']/m)
    if (em?.[1]) defaultEffort = em[1].trim()
  } catch {
    /* ignore */
  }

  const map = new Map<string, ModelOption>()
  const add = (m: ModelOption) => {
    if (!map.has(m.id)) map.set(m.id, m)
  }

  if (defaultModel) {
    add({ id: defaultModel, name: defaultModel, efforts: ['low', 'medium', 'high'] })
  }
  add({ id: 'gpt-5-codex', name: 'gpt-5-codex', efforts: ['low', 'medium', 'high'] })
  add({ id: 'o3', name: 'o3', efforts: ['low', 'medium', 'high'] })
  add({ id: 'o4-mini', name: 'o4-mini', efforts: ['low', 'medium', 'high'] })

  return {
    provider: 'codex',
    defaultModel,
    defaultMode: 'full-auto',
    defaultEffort,
    models: [...map.values()],
    modes: CODEX_MODES
  }
}

// ================================================================ OpenCode CLI
async function loadOpencodeCapabilities(): Promise<ProviderCapabilities> {
  const home = homedir()
  let defaultModel: string | undefined

  for (const name of ['opencode.jsonc', 'opencode.json']) {
    try {
      const raw = await fs.readFile(join(home, '.config', 'opencode', name), 'utf8')
      const m = raw.match(/"model"\s*:\s*"([^"]+)"/)
      if (m?.[1]) {
        defaultModel = m[1].trim()
        break
      }
    } catch {
      /* ignore */
    }
  }

  const map = new Map<string, ModelOption>()
  const add = (m: ModelOption) => {
    if (!map.has(m.id)) map.set(m.id, m)
  }

  try {
    const env = await getShellEnv()
    const resolved = resolveCliBinary('opencode', env)
    if (resolved) {
      const stdout = await new Promise<string>((resolve) => {
        execFile(
          resolved.file,
          [...resolved.prefixArgs, 'models'],
          { env: env as NodeJS.ProcessEnv, timeout: 8000, windowsHide: true },
          (_err, out) => resolve(out || '')
        )
      })
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (/^[^\s/]+\/[^\s]+$/.test(line)) {
          add({ id: line, name: line })
        }
      }
    }
  } catch {
    /* ignore */
  }

  if (defaultModel && !map.has(defaultModel)) {
    add({ id: defaultModel, name: defaultModel })
  }
  if (!defaultModel && map.size > 0) {
    defaultModel = map.keys().next().value
  }

  return {
    provider: 'opencode',
    defaultModel,
    defaultMode: 'build',
    models: [...map.values()],
    modes: OPENCODE_MODES
  }
}
