import type { ChatMessage, SlashSkill } from '../../shared/types'
import {
  closeDrawer,
  openAgentsDrawer,
  openChangelogDrawer,
  openConfigDrawer,
  openDoctorDrawer,
  openEffortDrawer,
  openHelpDrawer,
  openLoginDrawer,
  openMcpDrawer,
  openModeDrawer,
  openModelDrawer,
  openOrchDrawer,
  openPluginsDrawer,
  openSkillsDrawer,
  openStatusDrawer,
  openUsageDrawer,
  runLogoutFlow
} from './drawer'
import { esc } from './markdown'
import { renderHeaderAndComposerState, renderMessages, startNewSession } from './messages'
import { openRenameModal } from './modals'
import { ensureCapabilities, renderSidebar } from './sidebar'
import {
  activeKeyByProvider,
  api,
  autoGrowComposer,
  capabilities,
  chats,
  composerInput,
  defaultModeFor,
  findCurrentModelOption,
  findSession,
  formatOrchSpec,
  isInstalled,
  isOrchestratorActive,
  providerName,
  resolveOrchSelection,
  showToast,
  slashMenuEl,
  ui,
  type ChatViewState,
  type SlashCandidate
} from './state'

/**
 * Intercept built-in CLI control & inspection slash commands locally so they open cleanly
 * in the docked drawer above the composer without polluting the transcript or requiring terminal escapes.
 */
export async function tryHandleLocalSlashCommand(c: ChatViewState, prompt: string): Promise<boolean> {
  const m = prompt.match(/^\/([A-Za-z0-9_:-]+)(?:\s+([\s\S]*))?$/)
  if (!m) return false
  const cmd = m[1].toLowerCase()
  const arg = (m[2] ?? '').trim()
  const cap = await ensureCapabilities(c.provider)

  if (cmd === 'clear' || cmd === 'new') {
    closeDrawer()
    if (c.running) await stopChat(c.key)
    const cwd = c.cwd || (await api.ensureScratchDir())
    startNewSession(cwd, false)
    return true
  }

  if (cmd === 'terminal') {
    closeDrawer()
    await api.openInTerminal(c.provider, c.sessionId, c.cwd)
    showToast(`已在系統原生終端機開啟 ${providerName(c.provider)}`)
    return true
  }

  if (cmd === 'login' || cmd === 'auth') {
    await openLoginDrawer(c, arg)
    return true
  }

  if (cmd === 'logout') {
    await runLogoutFlow(c)
    return true
  }

  if (cmd === 'copy') {
    const lastAssist = [...c.messages].reverse().find((x) => x.role === 'assistant' && x.text.trim())
    if (!lastAssist) {
      showToast('目前沒有可複製的 AI 回覆', true)
      return true
    }
    api.copyText(lastAssist.text)
    showToast('已複製最後一則 AI 回覆')
    return true
  }

  if (cmd === 'export') {
    if (c.messages.length === 0) {
      showToast('目前對話沒有內容可匯出', true)
      return true
    }
    const mdOut = c.messages
      .map((x) =>
        x.role === 'user' ? `## User\n\n${x.text}` : x.role === 'assistant' ? `## Assistant\n\n${x.text}` : `> ${x.text}`
      )
      .join('\n\n---\n\n')
    api.copyText(mdOut)
    showToast('已將完整對話 Markdown 複製到剪貼簿')
    return true
  }

  if (cmd === 'rename') {
    closeDrawer()
    if (!arg) {
      const s = findSession(c.key)
      if (s) openRenameModal(s)
      else showToast('用法：/rename <新標題>', true)
      return true
    }
    c.title = arg
    const s = findSession(c.key)
    if (s) {
      s.title = arg
      await api.updateMeta(s.provider, s.id, { title: arg })
    }
    renderSidebar()
    showToast(`已將對話重新命名為「${arg}」`)
    return true
  }

  if (cmd === 'mode') {
    if (arg) {
      const hit = cap.modes.find(
        (x) => x.id.toLowerCase() === arg.toLowerCase() || x.name.toLowerCase() === arg.toLowerCase()
      )
      if (!hit) {
        showToast(`不支援的模式「${arg}」`, true)
        return true
      }
      c.mode = hit.id
      renderHeaderAndComposerState()
      showToast(`已切換模式：${hit.id}`)
      return true
    }
    await openModeDrawer(c)
    return true
  }

  if (cmd === 'plan' && !arg) {
    if (cap.modes.some((x) => x.id === 'plan')) {
      c.mode = 'plan'
      renderHeaderAndComposerState()
      showToast('已切換模式：plan（僅分析與規劃）')
      return true
    }
  }

  if (cmd === 'model') {
    if (arg) {
      if (arg.toLowerCase() === 'orchestrator' && cap.orchestrator) {
        openOrchDrawer(c)
        return true
      }
      if (arg === 'default' || arg === '預設') {
        c.model = ''
        localStorage.setItem(`opt:model:${c.provider}`, '')
        renderHeaderAndComposerState()
        showToast(`已重設為預設模型${cap.defaultModel ? ` (${cap.defaultModel})` : ''}`)
        return true
      }
      const hit = cap.models.find(
        (x) => x.id.toLowerCase() === arg.toLowerCase() || x.name.toLowerCase() === arg.toLowerCase()
      )
      const nextId = hit ? hit.id : arg
      c.model = nextId
      localStorage.setItem(`opt:model:${c.provider}`, nextId)
      renderHeaderAndComposerState()
      showToast(`已切換模型：${hit ? hit.name : nextId}`)
      return true
    }
    await openModelDrawer(c)
    return true
  }

  if (cmd === 'effort') {
    if (isOrchestratorActive(c)) {
      openOrchDrawer(c)
      showToast('Orchestrator 的思考強度請於此分別設定')
      return true
    }
    const activeModel = findCurrentModelOption(cap, c.model)
    const efforts = activeModel?.efforts
    if (!efforts || efforts.length === 0) {
      showToast(`${activeModel?.name || '此模型'}為固定思考強度，不支援調整`, true)
      return true
    }
    if (arg) {
      if (arg === 'default' || arg === '預設') {
        c.effort = ''
        localStorage.setItem(`opt:effort:${c.provider}`, '')
        renderHeaderAndComposerState()
        showToast('已重設為模型預設思考強度')
        return true
      }
      const hit = efforts.find((e) => e.toLowerCase() === arg.toLowerCase())
      if (!hit) {
        showToast(`不支援「${arg}」，可用：${efforts.join(', ')}`, true)
        return true
      }
      c.effort = hit
      localStorage.setItem(`opt:effort:${c.provider}`, hit)
      renderHeaderAndComposerState()
      showToast(`已切換思考強度：${hit}`)
      return true
    }
    await openEffortDrawer(c)
    return true
  }

  if (cmd === 'mcp') {
    await openMcpDrawer(c, arg)
    return true
  }
  if (cmd === 'plugins' || cmd === 'plugin') {
    await openPluginsDrawer(c, arg)
    return true
  }
  if (cmd === 'usage' || cmd === 'cost') {
    await openUsageDrawer(c)
    return true
  }
  if (cmd === 'status' || cmd === 'context') {
    openStatusDrawer(c)
    return true
  }
  if (cmd === 'doctor') {
    await openDoctorDrawer(c)
    return true
  }
  if (cmd === 'agents') {
    await openAgentsDrawer(c)
    return true
  }
  if (cmd === 'skills') {
    await openSkillsDrawer(c)
    return true
  }
  if (cmd === 'changelog') {
    await openChangelogDrawer(c)
    return true
  }
  if (cmd === 'config' || cmd === 'settings') {
    await openConfigDrawer(c)
    return true
  }
  if (cmd === 'help') {
    await openHelpDrawer(c)
    return true
  }

  return false
}

export async function sendCurrentPrompt(overrideText?: string): Promise<void> {
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!c || !isInstalled(c.provider)) return
  const raw = (overrideText ?? composerInput.value).trim()
  if (!raw) return
  const prompt = raw.replace(/^／/, '/')

  if (prompt.startsWith('/')) {
    hideSlashMenu()
    composerInput.value = ''
    c.draft = ''
    autoGrowComposer()
    if (await tryHandleLocalSlashCommand(c, prompt)) return
    if (c.running) {
      showToast('目前對話正在回覆中，請稍候或按停止後再送出 AI 指令', true)
      return
    }
  } else {
    if (c.running) return
    hideSlashMenu()
    closeDrawer()
    composerInput.value = ''
    c.draft = ''
    autoGrowComposer()
  }

  if (c.title === '新對話') {
    c.title = prompt.replace(/\s+/g, ' ').slice(0, 80)
  }

  c.messages.push({
    id: `u-${Date.now()}`,
    role: 'user',
    text: prompt,
    timestamp: Date.now()
  })
  const assistantMsg: ChatMessage = {
    id: `a-${Date.now()}`,
    role: 'assistant',
    text: '',
    tools: [],
    timestamp: Date.now(),
    streaming: true
  }
  c.messages.push(assistantMsg)
  c.running = true
  c.attention = false

  renderSidebar()
  renderMessages(true)

  const cap = capabilities[c.provider]
  const activeModel = findCurrentModelOption(cap, c.model)
  const useOrch = isOrchestratorActive(c) && Boolean(cap?.orchestrator)
  const orchSel = useOrch ? resolveOrchSelection(cap, c.orchestrator) : undefined
  const validEffort =
    !useOrch && activeModel?.efforts && activeModel.efforts.includes(c.effort) ? c.effort : undefined

  try {
    await api.sendPrompt({
      key: c.key,
      provider: c.provider,
      prompt,
      resumeId: c.sessionId,
      newSessionId: c.sessionId ? undefined : c.newSessionId,
      cwd: c.cwd,
      model: useOrch ? cap!.orchestrator!.baseModelId : c.model || undefined,
      mode: c.mode || undefined,
      effort: validEffort,
      orchestrator: orchSel
        ? {
            planner: formatOrchSpec(orchSel.plannerModel, orchSel.plannerEffort),
            executor: formatOrchSpec(orchSel.executorModel, orchSel.executorEffort)
          }
        : undefined
    })
  } catch (e: any) {
    assistantMsg.streaming = false
    assistantMsg.isError = true
    assistantMsg.text += `\n\n❌ ${e?.message ?? e}`
    c.running = false
    renderSidebar()
    renderMessages(true)
  }
}

export async function stopChat(key: string): Promise<void> {
  const c = chats.get(key)
  if (!c) return
  await api.stopPrompt(key)
  c.running = false
  const last = c.messages[c.messages.length - 1]
  if (last && last.streaming) last.streaming = false
  renderSidebar()
  if (ui.activeKey === key) renderMessages(false)
}

export async function discardPendingChat(key: string): Promise<void> {
  await stopChat(key)
  chats.delete(key)
  if (ui.activeKey === key) {
    ui.activeKey = null
    activeKeyByProvider[ui.provider] = null
  }
  renderSidebar()
}

export function buildSlashCandidates(c: ChatViewState, rawVal: string): SlashCandidate[] {
  const val = rawVal.replace(/^／/, '/')
  const cap = capabilities[c.provider]

  const argMatch = val.match(/^\/(mode|model|effort)\s+(\S[^\r\n]*)$/i)
  if (argMatch && cap) {
    const subCmd = argMatch[1].toLowerCase()
    const q = argMatch[2].trim().toLowerCase()
    if (subCmd === 'mode') {
      return cap.modes
        .filter((m) => !q || m.id.toLowerCase().includes(q))
        .map((m) => ({
          insert: `/mode ${m.id}`,
          submitDirectly: true,
          name: `/mode ${m.id}`,
          tag: (c.mode || defaultModeFor(c.provider)) === m.id ? '目前' : '模式',
          isCommand: true,
          description: m.description
        }))
    }
    if (subCmd === 'model') {
      const items: SlashCandidate[] = [
        {
          insert: `/model default`,
          submitDirectly: true,
          name: `/model default`,
          tag: !c.model ? '目前' : '預設',
          isCommand: true,
          description: cap.defaultModel ? `使用 CLI 預設 (${cap.defaultModel})` : '使用 CLI 預設模型'
        },
        ...cap.models.map((m) => ({
          insert: `/model ${m.id}`,
          submitDirectly: true,
          name: `/model ${m.id}`,
          argsHint: m.name !== m.id ? m.name : undefined,
          tag: c.model === m.id ? '目前' : '模型',
          isCommand: true,
          description: m.description
        }))
      ]
      return items.filter(
        (it) => !q || it.name.toLowerCase().includes(q) || (it.argsHint ?? '').toLowerCase().includes(q)
      )
    }
    if (subCmd === 'effort') {
      const activeModel = findCurrentModelOption(cap, c.model)
      const efforts = activeModel?.efforts ?? []
      return efforts
        .filter((e) => !q || e.toLowerCase().includes(q))
        .map((e) => ({
          insert: `/effort ${e}`,
          submitDirectly: true,
          name: `/effort ${e}`,
          tag: c.effort === e ? '目前' : '強度',
          isCommand: true,
          description: `將 ${activeModel?.name || '模型'} 思考強度設為 ${e}`
        }))
    }
  }

  const cmdMatch = val.match(/^\/([^\s]*)$/)
  if (!cmdMatch) return []
  const q = cmdMatch[1].toLowerCase()
  const tagMap: Record<SlashSkill['source'], string> = {
    command: '指令',
    project: '專案',
    user: 'Skill',
    builtin: '內建'
  }
  const immediateNoArg = new Set([
    'model',
    'mode',
    'effort',
    'mcp',
    'plugins',
    'plugin',
    'usage',
    'cost',
    'status',
    'context',
    'doctor',
    'agents',
    'skills',
    'changelog',
    'config',
    'settings',
    'copy',
    'export',
    'help',
    'clear',
    'new',
    'login',
    'auth',
    'logout',
    'terminal'
  ])

  return c.skills
    .filter((s) => s.name.toLowerCase().includes(q) || (s.description ?? '').toLowerCase().includes(q))
    .slice(0, 30)
    .map((s) => ({
      insert: immediateNoArg.has(s.name) ? `/${s.name}` : `/${s.name} `,
      submitDirectly: immediateNoArg.has(s.name),
      name: `/${s.name}`,
      argsHint: s.argsHint,
      tag: tagMap[s.source],
      isCommand: s.source === 'command',
      description: s.description
    }))
}

export function updateSlashMenu(): void {
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!c) return hideSlashMenu()
  const list = buildSlashCandidates(c, composerInput.value)
  if (list.length === 0) return hideSlashMenu()

  ui.slashItems = list
  if (ui.slashIndex >= ui.slashItems.length) ui.slashIndex = 0

  slashMenuEl.innerHTML = ui.slashItems
    .map(
      (it, idx) => `<div class="slash-item ${idx === ui.slashIndex ? 'active' : ''}" data-idx="${idx}">
        <span class="slash-name">${esc(it.name)}</span>
        ${it.argsHint ? `<span class="slash-args">${esc(it.argsHint)}</span>` : ''}
        <span class="slash-tag ${it.isCommand ? 'cmd' : ''}">${esc(it.tag)}</span>
        <span class="slash-desc">${esc(it.description || '')}</span>
      </div>`
    )
    .join('')
  slashMenuEl.hidden = false
}

export function hideSlashMenu(): void {
  slashMenuEl.hidden = true
  ui.slashItems = []
  ui.slashIndex = 0
}

export function applySlashCandidate(cand: SlashCandidate): void {
  hideSlashMenu()
  if (cand.submitDirectly) {
    void sendCurrentPrompt(cand.insert)
    return
  }
  composerInput.value = cand.insert
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (c) c.draft = composerInput.value
  autoGrowComposer()
  composerInput.focus()
  updateSlashMenu()
}
