import type { AuthStatusInfo, McpServerInfo, OrchestratorSelection, PickerChoice, PluginInfo, UsageInfo } from '../../shared/types'
import { esc } from './markdown'
import { ensureSkillsLoaded, renderHeaderAndComposerState, renderOrchFieldOpts } from './messages'
import { detectClis, ensureCapabilities } from './sidebar'
import { hideSlashMenu, sendCurrentPrompt } from './slash'
import {
  PROVIDERS,
  $,
  api,
  autoGrowComposer,
  capabilities,
  chats,
  cliDrawerEl,
  cliStatuses,
  composerInput,
  defaultModeFor,
  defaultOrchEffort,
  findCurrentModelOption,
  formatOrchSummary,
  isOrchestratorActive,
  modePill,
  orchPill,
  providerName,
  resolveOrchSelection,
  shortModelName,
  shortPath,
  showToast,
  slashMenuEl,
  ui,
  type ChatViewState,
  type DrawerState
} from './state'

function modelLabel(c: ChatViewState, val: string): string {
  const cap = capabilities[c.provider]
  if (!val) return cap?.defaultModel ? `Default (${cap.defaultModel})` : 'Default'
  return cap?.models.find((m) => m.id === val)?.name || val
}

function syncDrawerPillState(): void {
  const d = ui.activeDrawer
  orchPill.classList.toggle('open', Boolean(d && (d.id === 'orchestrator' || d.id === 'model')))
  modePill.classList.toggle('open', Boolean(d && d.id === 'mode'))
}

export function closeDrawer(): void {
  if (!ui.activeDrawer) return
  if (ui.activeDrawer.id === 'login-running') {
    void api.cancelCliLogin(ui.provider)
  }
  ui.activeDrawer = null
  cliDrawerEl.hidden = true
  cliDrawerEl.innerHTML = ''
  syncDrawerPillState()
}

function renderOrchConfigPanel(
  c: ChatViewState,
  draft: OrchestratorSelection,
  activeField: number,
  showConfirmBtn: boolean
): string {
  const cap = capabilities[c.provider]
  const oc = cap?.orchestrator
  if (!oc) return ''
  const pModel = oc.planners.find((x) => x.id === draft.plannerModel) ?? oc.planners[0]
  const eModel = oc.executors.find((x) => x.id === draft.executorModel) ?? oc.executors[0]
  const pEfforts = (pModel?.efforts ?? []).map((e) => ({ value: e, label: e }))
  const eEfforts = (eModel?.efforts ?? []).map((e) => ({ value: e, label: e }))

  return `<div class="cli-orch-panel">
    <div class="orch-line">
      <div class="orch-field ${activeField === 0 ? 'active' : ''}">
        <span class="orch-role">Planner:</span>
        ${renderOrchFieldOpts(
          0,
          oc.planners.map((pm) => ({ value: pm.id, label: shortModelName(cap, pm.id) })),
          draft.plannerModel
        )}
      </div>
      ${
        pEfforts.length
          ? `<div class="orch-field ${activeField === 1 ? 'active' : ''}">
              <span class="orch-effort-lbl">Effort:</span>
              ${renderOrchFieldOpts(1, pEfforts, draft.plannerEffort)}
            </div>`
          : ''
      }
    </div>
    <div class="orch-line">
      <div class="orch-field ${activeField === 2 ? 'active' : ''}">
        <span class="orch-role">Executor:</span>
        ${renderOrchFieldOpts(
          2,
          oc.executors.map((em) => ({ value: em.id, label: shortModelName(cap, em.id) })),
          draft.executorModel
        )}
      </div>
      ${
        eEfforts.length
          ? `<div class="orch-field ${activeField === 3 ? 'active' : ''}">
              <span class="orch-effort-lbl">Effort:</span>
              ${renderOrchFieldOpts(3, eEfforts, draft.executorEffort)}
            </div>`
          : ''
      }
    </div>
    ${showConfirmBtn ? `<div class="orch-actions"><button type="button" class="orch-confirm">確認 ↵</button></div>` : ''}
  </div>`
}

export function renderDrawer(): void {
  const d = ui.activeDrawer
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!d || !c || d.chatKey !== c.key) {
    closeDrawer()
    return
  }

  let bodyHtml = ''
  let footHint = 'Esc 關閉'

  if (d.loading) {
    bodyHtml = `<div style="padding:10px 4px;color:var(--muted)">載入中…</div>`
  } else if (d.kind === 'orchestrator' && d.orchDraft) {
    bodyHtml = renderOrchConfigPanel(c, d.orchDraft, d.orchField ?? 0, false)
    footHint = 'Tab 切換欄位 · ←→ 調整 · Enter 套用 · Esc 關閉'
  } else if (d.kind === 'picker' && d.choices) {
    const cap = capabilities[c.provider]
    const oc = cap?.orchestrator
    bodyHtml = d.choices
      .map((ch, i) => {
        const sel = i === d.index
        const isOrch = d.pickerKind === 'model' && ch.value === 'orchestrator' && Boolean(oc)
        if (isOrch && sel && oc) {
          const draft = d.orchDraft ?? resolveOrchSelection(cap, c.orchestrator)
          return `<div class="cli-menu-row sel has-orch" data-pick-idx="${i}">
            <div class="cli-menu-row-head">
              <span class="m-cursor">❯</span>
              <span class="m-num">${i + 1}.</span>
              <span class="m-label">${esc(ch.label)}</span>
              ${ch.active ? '<span class="m-check">✔</span>' : ''}
              ${ch.description ? `<span class="m-desc">${esc(ch.description)}</span>` : ''}
            </div>
            ${renderOrchConfigPanel(c, draft, d.orchField ?? 0, true)}
          </div>`
        }
        const desc = isOrch ? formatOrchSummary(cap, resolveOrchSelection(cap, c.orchestrator), true) : ch.description
        return `<div class="cli-menu-row ${sel ? 'sel' : ''}" data-pick-idx="${i}">
          <span class="m-cursor">${sel ? '❯' : ''}</span>
          <span class="m-num">${i + 1}.</span>
          <span class="m-label">${esc(ch.label)}</span>
          ${ch.active ? '<span class="m-check">✔</span>' : ''}
          ${desc ? `<span class="m-desc">${esc(desc)}</span>` : ''}
        </div>`
      })
      .join('')
    const activeChoice = d.choices[d.index]
    footHint =
      d.pickerKind === 'model' && activeChoice?.value === 'orchestrator' && oc
        ? '↑↓ 移動 · Tab 欄位 · ←→ 調整 · Enter 確認 · Esc 關閉'
        : `↑↓ 移動 · Enter 確認 · Esc ${d.pickerKind === 'mcp-action' || d.pickerKind === 'plugin-action' ? '返回' : '關閉'}`
  } else if (d.infoHtml) {
    bodyHtml = d.infoHtml
  }

  const actionsHtml = (d.actions ?? [])
    .map(
      (a) =>
        `<button type="button" class="drawer-btn ${a.primary ? 'primary' : ''}" data-drawer-act="${esc(a.id)}">${esc(
          a.label
        )}</button>`
    )
    .join('')

  cliDrawerEl.innerHTML = `<div class="drawer-head">
      <div class="drawer-head-text">
        <div class="drawer-title">${esc(d.title)}</div>
        ${d.sub ? `<div class="drawer-sub">${esc(d.sub)}</div>` : ''}
      </div>
      <button type="button" class="drawer-close" title="關閉 (Esc)">✕</button>
    </div>
    <div class="drawer-body">${bodyHtml}</div>
    <div class="drawer-foot">
      <span>${esc(footHint)}</span>
      ${actionsHtml ? `<div class="drawer-actions">${actionsHtml}</div>` : ''}
    </div>`

  cliDrawerEl.hidden = false
  syncDrawerPillState()
  requestAnimationFrame(() => {
    cliDrawerEl.querySelector('.cli-menu-row.sel')?.scrollIntoView({ block: 'nearest' })
  })
}

function setDrawer(state: DrawerState): void {
  hideSlashMenu()
  ui.activeDrawer = { ...state, openedAt: Date.now() }
  renderDrawer()
}

export function updateDrawerSelection(idx: number): void {
  const d = ui.activeDrawer
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!d || !c || !d.choices) return
  const prev = d.choices[d.index]
  const next = d.choices[idx]
  d.index = idx
  if (d.pickerKind === 'model' && (prev?.value === 'orchestrator' || next?.value === 'orchestrator')) {
    renderDrawer()
    return
  }
  cliDrawerEl.querySelectorAll<HTMLElement>('.cli-menu-row').forEach((r) => {
    const sel = Number(r.dataset.pickIdx) === idx
    r.classList.toggle('sel', sel)
    const cur = r.querySelector('.m-cursor')
    if (cur) cur.textContent = sel ? '❯' : ''
  })
  cliDrawerEl.querySelector('.cli-menu-row.sel')?.scrollIntoView({ block: 'nearest' })
}

export function updateOrchDraftField(c: ChatViewState, field: 0 | 1 | 2 | 3, val: string): void {
  const d = ui.activeDrawer
  const cap = capabilities[c.provider]
  const oc = cap?.orchestrator
  if (!d || !oc || !d.orchDraft) return
  const draft = d.orchDraft
  if (field === 0) {
    const pm = oc.planners.find((m) => m.id === val)
    if (!pm) return
    draft.plannerModel = pm.id
    if (!pm.efforts?.includes(draft.plannerEffort)) draft.plannerEffort = defaultOrchEffort(pm.efforts)
  } else if (field === 1) {
    draft.plannerEffort = val
  } else if (field === 2) {
    const em = oc.executors.find((m) => m.id === val)
    if (!em) return
    draft.executorModel = em.id
    if (!em.efforts?.includes(draft.executorEffort)) draft.executorEffort = defaultOrchEffort(em.efforts)
  } else if (field === 3) {
    draft.executorEffort = val
  }
  d.orchField = field
  renderDrawer()
}

function stepOrchField(c: ChatViewState, dir: 1 | -1): void {
  const d = ui.activeDrawer
  const cap = capabilities[c.provider]
  const oc = cap?.orchestrator
  if (!d || !oc || !d.orchDraft) return
  const draft = d.orchDraft
  const field = d.orchField ?? 0
  let list: string[] = []
  let cur = ''
  if (field === 0) {
    list = oc.planners.map((m) => m.id)
    cur = draft.plannerModel
  } else if (field === 1) {
    list = oc.planners.find((m) => m.id === draft.plannerModel)?.efforts ?? []
    cur = draft.plannerEffort
  } else if (field === 2) {
    list = oc.executors.map((m) => m.id)
    cur = draft.executorModel
  } else {
    list = oc.executors.find((m) => m.id === draft.executorModel)?.efforts ?? []
    cur = draft.executorEffort
  }
  if (list.length === 0) return
  const idx = list.indexOf(cur)
  const next = list[(Math.max(0, idx) + dir + list.length) % list.length]
  updateOrchDraftField(c, field, next)
}

function commitOrchestratorSelection(c: ChatViewState, draft: OrchestratorSelection): void {
  const cap = capabilities[c.provider]!
  c.model = 'orchestrator'
  c.orchestrator = { ...draft }
  localStorage.setItem(`opt:model:${c.provider}`, 'orchestrator')
  localStorage.setItem('opt:orch:agy', JSON.stringify(c.orchestrator))
  closeDrawer()
  renderHeaderAndComposerState()
  showToast(`已切換 Orchestrator：${formatOrchSummary(cap, c.orchestrator, true)}`)
}

function cancelDrawer(c: ChatViewState): void {
  const d = ui.activeDrawer
  if (!d) return
  if (d.pickerKind === 'mcp-action' && d.servers) {
    showMcpServerPicker(c, d.servers)
    return
  }
  if (d.pickerKind === 'plugin-action' && d.plugins) {
    showPluginPicker(c, d.plugins)
    return
  }
  closeDrawer()
}

export async function chooseDrawerChoice(c: ChatViewState, idx: number): Promise<void> {
  const d = ui.activeDrawer
  if (!d || !d.choices) return
  const ch = d.choices[idx]
  if (!ch) return
  const val = ch.value

  if (d.pickerKind === 'model') {
    if (val === 'orchestrator' && capabilities[c.provider]?.orchestrator) {
      const cap = capabilities[c.provider]!
      commitOrchestratorSelection(c, d.orchDraft ? d.orchDraft : resolveOrchSelection(cap, c.orchestrator))
      return
    }
    c.model = val
    localStorage.setItem(`opt:model:${c.provider}`, val)
    closeDrawer()
    renderHeaderAndComposerState()
    showToast(`已切換模型：${modelLabel(c, val)}`)
    return
  }

  if (d.pickerKind === 'mode') {
    c.mode = val
    closeDrawer()
    renderHeaderAndComposerState()
    showToast(`已切換模式：${val}`)
    return
  }

  if (d.pickerKind === 'effort') {
    c.effort = val
    localStorage.setItem(`opt:effort:${c.provider}`, val)
    closeDrawer()
    renderHeaderAndComposerState()
    showToast(`已切換思考強度：${val || '預設'}`)
    return
  }

  if (d.pickerKind === 'mcp-server') {
    const server = d.servers?.find((s) => s.name === val)
    if (server) showMcpActionPicker(c, server, d.servers!)
    return
  }

  if (d.pickerKind === 'mcp-action' && d.server) {
    const server = d.server
    const servers = d.servers ?? []
    if (val === 'back') {
      showMcpServerPicker(c, servers)
      return
    }
    setDrawer({
      chatKey: c.key,
      id: 'mcp-result',
      kind: 'info',
      title: `MCP · ${server.name}`,
      sub: `執行 ${val} 中…`,
      loading: true,
      index: 0
    })
    const res = await api.mcpRun(c.provider, [val, server.name], c.cwd)
    const outText = res.output || (res.code === 0 ? 'Done' : 'Failed')
    setDrawer({
      chatKey: c.key,
      id: 'mcp-result',
      kind: 'info',
      title: `MCP · ${server.name} (${val})`,
      infoHtml: `<pre class="drawer-pre">${esc(outText)}</pre>`,
      copyText: outText,
      index: 0,
      actions: [
        { id: 'mcp-back', label: '← 返回 MCP 清單', primary: true },
        { id: 'copy', label: '複製輸出' }
      ]
    })
    return
  }

  if (d.pickerKind === 'plugin') {
    const plugin = d.plugins?.find((p) => p.name === val)
    if (plugin) showPluginActionPicker(c, plugin, d.plugins!)
    return
  }

  if (d.pickerKind === 'plugin-action' && d.plugin) {
    const plugin = d.plugin
    const plugins = d.plugins ?? []
    if (val === 'back') {
      showPluginPicker(c, plugins)
      return
    }
    setDrawer({
      chatKey: c.key,
      id: 'plugin-result',
      kind: 'info',
      title: `Plugin · ${plugin.name}`,
      sub: `執行 ${val} 中…`,
      loading: true,
      index: 0
    })
    const res = await api.runCliCommand(c.provider, ['plugin', val, plugin.name], c.cwd)
    const outText = res.output || (res.code === 0 ? 'Done' : 'Failed')
    setDrawer({
      chatKey: c.key,
      id: 'plugin-result',
      kind: 'info',
      title: `Plugin · ${plugin.name} (${val})`,
      infoHtml: `<pre class="drawer-pre">${esc(outText)}</pre>`,
      copyText: outText,
      index: 0,
      actions: [
        { id: 'plugins-back', label: '← 返回 Plugin 清單', primary: true },
        { id: 'copy', label: '複製輸出' }
      ]
    })
    return
  }

  if (d.pickerKind === 'skill') {
    closeDrawer()
    composerInput.value = `/${val} `
    c.draft = composerInput.value
    autoGrowComposer()
    composerInput.focus()
    return
  }

  if (d.pickerKind === 'help') {
    closeDrawer()
    void sendCurrentPrompt(`/${val}`)
  }
}

function mcpStatusGlyph(s: McpServerInfo): string {
  if (s.status === 'connected' || s.status === 'enabled') return '✔'
  if (s.status === 'failed') return '✘'
  if (s.status === 'pending') return '⏸'
  if (s.status === 'disabled') return '○'
  return '△'
}

function showMcpServerPicker(c: ChatViewState, servers: McpServerInfo[]): void {
  const choices: PickerChoice[] = servers.map((s) => ({
    kind: 'mcp-server',
    value: s.name,
    label: `${mcpStatusGlyph(s)} ${s.name}`,
    description: [s.statusText.replace(/^[✔✓✘✗⏸△⚠!]\s*/, ''), s.target].filter(Boolean).join(' · ')
  }))
  setDrawer({
    chatKey: c.key,
    id: 'mcp',
    kind: 'picker',
    pickerKind: 'mcp-server',
    title: 'Manage MCP servers',
    sub: `${servers.length} server${servers.length === 1 ? '' : 's'} · ${providerName(c.provider)}`,
    choices,
    servers,
    index: 0,
    actions: [{ id: 'mcp-refresh', label: '重新檢查' }]
  })
}

function showMcpActionPicker(c: ChatViewState, server: McpServerInfo, servers: McpServerInfo[]): void {
  const p = c.provider
  const isRemote = server.type === 'http' || server.type === 'sse' || /^https?:/i.test(server.target)
  const actions: { value: string; label: string; description?: string }[] = []
  if (p !== 'agy') actions.push({ value: 'get', label: 'View details', description: '查看設定並重新檢查連線' })
  if (p === 'agy' || p === 'codex') {
    if (server.status === 'disabled') actions.push({ value: 'enable', label: 'Enable', description: '啟用' })
    else if (p === 'agy') actions.push({ value: 'disable', label: 'Disable', description: '停用' })
  }
  if (p !== 'agy' && (isRemote || server.name.startsWith('claude.ai'))) {
    actions.push({ value: 'login', label: 'Authenticate', description: '登入驗證（會開啟瀏覽器）' })
    actions.push({ value: 'logout', label: 'Clear authentication', description: '清除已儲存的驗證' })
  }
  actions.push({ value: 'remove', label: 'Remove', description: '移除此 MCP server' })
  actions.push({ value: 'back', label: 'Back', description: '回到清單' })
  setDrawer({
    chatKey: c.key,
    id: 'mcp',
    kind: 'picker',
    pickerKind: 'mcp-action',
    title: server.name,
    sub: [server.statusText || server.status, server.type ? `Type: ${server.type}` : '', server.target]
      .filter(Boolean)
      .join(' · '),
    choices: actions.map((a) => ({ kind: 'mcp-action', ...a })),
    servers,
    server,
    index: 0
  })
}

function showPluginPicker(c: ChatViewState, plugins: PluginInfo[]): void {
  const choices: PickerChoice[] = plugins.map((p) => ({
    kind: 'plugin',
    value: p.name,
    label: `${p.enabled ? '✔' : '✘'} ${p.name}`,
    description: p.statusText,
    active: p.enabled
  }))
  setDrawer({
    chatKey: c.key,
    id: 'plugins',
    kind: 'picker',
    pickerKind: 'plugin',
    title: 'Plugins',
    sub: `${plugins.length} 個 plugin · ${providerName(c.provider)}`,
    choices,
    plugins,
    index: 0,
    actions: [{ id: 'plugins-refresh', label: '重新整理' }]
  })
}

function showPluginActionPicker(c: ChatViewState, plugin: PluginInfo, plugins: PluginInfo[]): void {
  const actions: { value: string; label: string; description?: string }[] = []
  if (plugin.enabled) actions.push({ value: 'disable', label: 'Disable', description: '停用此 plugin' })
  else actions.push({ value: 'enable', label: 'Enable', description: '啟用此 plugin' })
  actions.push({ value: 'uninstall', label: 'Uninstall', description: '解除安裝' })
  actions.push({ value: 'back', label: 'Back', description: '回到清單' })
  setDrawer({
    chatKey: c.key,
    id: 'plugins',
    kind: 'picker',
    pickerKind: 'plugin-action',
    title: plugin.name,
    sub: `Status: ${plugin.statusText}`,
    choices: actions.map((a) => ({ kind: 'plugin-action', ...a })),
    plugins,
    plugin,
    index: 0
  })
}

function splitArgs(s: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

export function openOrchDrawer(c: ChatViewState): void {
  const cap = capabilities[c.provider]
  if (!cap?.orchestrator) {
    void openModelDrawer(c)
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'orchestrator',
    kind: 'orchestrator',
    title: 'Orchestrator 設定',
    sub: '分別指定規劃模型 (Planner) 與執行模型 (Executor) 及其思考強度',
    orchDraft: resolveOrchSelection(cap, c.orchestrator),
    orchField: 0,
    index: 0,
    actions: [
      { id: 'orch-all-models', label: '切換其他模型…' },
      { id: 'orch-save', label: '確認 ↵', primary: true }
    ]
  })
}

export async function openModelDrawer(c: ChatViewState): Promise<void> {
  const cap = await ensureCapabilities(c.provider)
  const choices: PickerChoice[] = [
    {
      kind: 'model',
      value: '',
      label: 'Default (recommended)',
      description: cap.defaultModel ? `CLI 預設 · ${cap.defaultModel}` : 'CLI 預設模型',
      active: !c.model
    },
    ...cap.models.map((x) => ({
      kind: 'model' as const,
      value: x.id,
      label: x.name,
      description: x.description,
      active: c.model === x.id
    }))
  ]
  const activeIdx = choices.findIndex((ch) => ch.active)
  setDrawer({
    chatKey: c.key,
    id: 'model',
    kind: 'picker',
    pickerKind: 'model',
    title: 'Select model',
    sub: `${providerName(c.provider)} · 適用於目前及後續對話`,
    choices,
    index: activeIdx >= 0 ? activeIdx : 0,
    orchDraft: cap.orchestrator ? resolveOrchSelection(cap, c.orchestrator) : undefined,
    orchField: 0
  })
}

export async function openModeDrawer(c: ChatViewState): Promise<void> {
  const cap = await ensureCapabilities(c.provider)
  const curMode = c.mode || defaultModeFor(c.provider)
  const choices: PickerChoice[] = cap.modes.map((x) => ({
    kind: 'mode',
    value: x.id,
    label: x.id,
    description: x.description,
    active: curMode === x.id
  }))
  const activeIdx = choices.findIndex((ch) => ch.active)
  setDrawer({
    chatKey: c.key,
    id: 'mode',
    kind: 'picker',
    pickerKind: 'mode',
    title: 'Select mode',
    sub: `目前：${curMode}`,
    choices,
    index: activeIdx >= 0 ? activeIdx : 0
  })
}

export async function openEffortDrawer(c: ChatViewState): Promise<void> {
  if (isOrchestratorActive(c)) {
    openOrchDrawer(c)
    showToast('Orchestrator 的思考強度請在此分別設定 Planner 與 Executor')
    return
  }
  const cap = await ensureCapabilities(c.provider)
  const activeModel = findCurrentModelOption(cap, c.model)
  const efforts = activeModel?.efforts
  if (!efforts || efforts.length === 0) {
    showToast(`${activeModel?.name || '此模型'}為固定思考強度，不支援調整`, true)
    return
  }
  const choices: PickerChoice[] = [
    {
      kind: 'effort',
      value: '',
      label: 'Default',
      description: activeModel?.defaultEffort ? `模型預設 · ${activeModel.defaultEffort}` : '模型預設',
      active: !c.effort
    },
    ...efforts.map((e) => ({
      kind: 'effort' as const,
      value: e,
      label: e,
      active: c.effort === e
    }))
  ]
  const activeIdx = choices.findIndex((ch) => ch.active)
  setDrawer({
    chatKey: c.key,
    id: 'effort',
    kind: 'picker',
    pickerKind: 'effort',
    title: 'Select effort level',
    sub: `Model: ${activeModel?.name || modelLabel(c, c.model)}`,
    choices,
    index: activeIdx >= 0 ? activeIdx : 0
  })
}

export async function openMcpDrawer(c: ChatViewState, arg: string): Promise<void> {
  if (arg) {
    setDrawer({
      chatKey: c.key,
      id: 'mcp',
      kind: 'info',
      title: `MCP · ${arg}`,
      sub: '執行中…',
      loading: true,
      index: 0
    })
    const res = await api.mcpRun(c.provider, splitArgs(arg), c.cwd)
    const out = res.output || (res.code === 0 ? 'Done' : 'Failed')
    setDrawer({
      chatKey: c.key,
      id: 'mcp',
      kind: 'info',
      title: `MCP · ${arg}`,
      infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
      copyText: out,
      index: 0,
      actions: [
        { id: 'mcp-refresh', label: '查看 MCP 清單', primary: true },
        { id: 'copy', label: '複製輸出' }
      ]
    })
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'mcp',
    kind: 'info',
    title: 'Manage MCP servers',
    sub: 'Checking MCP server health…',
    loading: true,
    index: 0
  })
  const res = await api.mcpList(c.provider, c.cwd)
  if (!ui.activeDrawer || ui.activeDrawer.chatKey !== c.key || ui.activeDrawer.id !== 'mcp') return
  if (res.servers.length === 0) {
    const out = (res.raw || 'No MCP servers configured.') + '\n\n新增方式：/mcp add <名稱> <指令或網址> [參數...]'
    setDrawer({
      chatKey: c.key,
      id: 'mcp',
      kind: 'info',
      title: 'Manage MCP servers',
      sub: providerName(c.provider),
      infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
      copyText: out,
      index: 0,
      actions: [{ id: 'mcp-refresh', label: '重新檢查' }]
    })
    return
  }
  showMcpServerPicker(c, res.servers)
}

export async function openPluginsDrawer(c: ChatViewState, arg: string): Promise<void> {
  if (arg) {
    setDrawer({
      chatKey: c.key,
      id: 'plugins',
      kind: 'info',
      title: `Plugin · ${arg}`,
      sub: '執行中…',
      loading: true,
      index: 0
    })
    const res = await api.runCliCommand(c.provider, ['plugin', ...splitArgs(arg)], c.cwd)
    const out = res.output || (res.code === 0 ? 'Done' : 'Failed')
    setDrawer({
      chatKey: c.key,
      id: 'plugins',
      kind: 'info',
      title: `Plugin · ${arg}`,
      infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
      copyText: out,
      index: 0,
      actions: [
        { id: 'plugins-refresh', label: '查看 Plugin 清單', primary: true },
        { id: 'copy', label: '複製輸出' }
      ]
    })
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'plugins',
    kind: 'info',
    title: 'Plugins',
    sub: '載入清單中…',
    loading: true,
    index: 0
  })
  const res = await api.listPlugins(c.provider, c.cwd)
  if (!ui.activeDrawer || ui.activeDrawer.chatKey !== c.key || ui.activeDrawer.id !== 'plugins') return
  if (res.plugins.length === 0) {
    const out = res.raw || 'No plugins installed.'
    setDrawer({
      chatKey: c.key,
      id: 'plugins',
      kind: 'info',
      title: 'Plugins',
      sub: providerName(c.provider),
      infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
      copyText: out,
      index: 0,
      actions: [{ id: 'plugins-refresh', label: '重新整理' }]
    })
    return
  }
  showPluginPicker(c, res.plugins)
}

export async function openUsageDrawer(c: ChatViewState): Promise<void> {
  setDrawer({
    chatKey: c.key,
    id: 'usage',
    kind: 'info',
    title: 'Usage & Quota',
    sub: `讀取 ${providerName(c.provider)} 額度資訊中…`,
    loading: true,
    index: 0
  })
  const info: UsageInfo = await api.getUsage(c.provider)
  if (!ui.activeDrawer || ui.activeDrawer.chatKey !== c.key || ui.activeDrawer.id !== 'usage') return

  let html = ''
  if (info.quotas && info.quotas.length > 0) {
    html += `<div class="usage-grid">`
    for (const q of info.quotas) {
      const pct = q.percent
      const resetTxt = q.resetAt ? ` · 重置：${new Date(q.resetAt).toLocaleString('zh-TW')}` : ''
      html += `<div class="usage-row">
        <div class="usage-row-top">
          <span class="usage-name">${esc(q.group)} · ${esc(q.window)}</span>
          <span class="usage-meta">${esc(q.statusText)}${esc(resetTxt)}</span>
        </div>
        ${
          pct !== undefined
            ? `<div class="usage-bar-track"><div class="usage-bar-fill ${pct <= 15 ? 'low' : ''}" style="width:${Math.max(
                0,
                Math.min(100, pct)
              )}%"></div></div>`
            : ''
        }
      </div>`
    }
    html += `</div>`
  } else if (info.account && Object.keys(info.account).length > 0) {
    html += `<div class="kv-grid">`
    for (const [k, v] of Object.entries(info.account)) {
      html += `<div class="kv-k">${esc(k)}</div><div class="kv-v">${esc(v)}</div>`
    }
    html += `</div>`
  } else {
    html += `<pre class="drawer-pre">${esc(info.raw || '無額度資料')}</pre>`
  }

  const userTurns = c.messages.filter((m) => m.role === 'user').length
  const toolCalls = c.messages.reduce((n, m) => n + (m.tools?.length ?? 0), 0)
  html += `<div style="margin-top:10px;padding-top:8px;border-top:1px solid #2b2b30;font-size:12px;color:var(--muted)">目前對話：${userTurns} 輪提問 · ${toolCalls} 次工具呼叫</div>`

  setDrawer({
    chatKey: c.key,
    id: 'usage',
    kind: 'info',
    title: 'Usage & Quota',
    sub: providerName(c.provider),
    infoHtml: html,
    copyText: info.raw,
    index: 0,
    actions: [
      { id: 'usage-refresh', label: '重新整理', primary: true },
      ...(c.provider === 'claude' ? [{ id: 'open-terminal', label: '在終端機開 /usage' }] : [])
    ]
  })
}

export function openStatusDrawer(c: ChatViewState): void {
  const cap = capabilities[c.provider]
  const st = cliStatuses[c.provider]
  const modelText = isOrchestratorActive(c)
    ? `Orchestrator (${formatOrchSummary(cap, resolveOrchSelection(cap, c.orchestrator), true)})`
    : modelLabel(c, c.model)
  const rows: [string, string][] = [
    ['CLI', `${providerName(c.provider)}${st?.version ? ` (${st.version})` : ''}`],
    ['Session ID', c.sessionId ?? c.newSessionId ?? '新對話'],
    ['工作目錄', c.cwd ? shortPath(c.cwd) : '未指定'],
    ['模型', modelText],
    ['執行模式', c.mode || defaultModeFor(c.provider)],
    ['思考強度', isOrchestratorActive(c) ? '由 Planner / Executor 個別設定' : c.effort || '預設'],
    ['狀態', c.running ? '執行中…' : '待命'],
    ['對話統計', `${c.messages.length} 則訊息`]
  ]
  const infoHtml = `<div class="kv-grid">${rows
    .map(([k, v]) => `<div class="kv-k">${esc(k)}</div><div class="kv-v">${esc(v)}</div>`)
    .join('')}</div>`
  setDrawer({
    chatKey: c.key,
    id: 'status',
    kind: 'info',
    title: 'Session Status',
    sub: c.title,
    infoHtml,
    copyText: rows.map(([k, v]) => `${k}: ${v}`).join('\n'),
    index: 0,
    actions: [
      { id: 'copy', label: '複製狀態' },
      { id: 'open-login', label: '帳號 / 登入' },
      { id: 'open-terminal', label: '在終端機開啟' }
    ]
  })
}

export async function openLoginDrawer(c: ChatViewState, arg = ''): Promise<void> {
  const cleanArg = arg.trim().toLowerCase()
  if (cleanArg === 'claudeai' || cleanArg === 'console' || cleanArg === 'sso' || cleanArg === 'start') {
    await runLoginFlow(c, cleanArg === 'start' ? undefined : cleanArg)
    return
  }

  setDrawer({
    chatKey: c.key,
    id: 'login',
    kind: 'info',
    title: `${providerName(c.provider)} 帳號與登入`,
    sub: '檢查登入狀態中…',
    loading: true,
    index: 0
  })

  const st: AuthStatusInfo = await api.getAuthStatus(c.provider)
  if (!ui.activeDrawer || ui.activeDrawer.chatKey !== c.key || ui.activeDrawer.id !== 'login') return

  const rows: [string, string][] = [['狀態', st.loggedIn ? '✔ 已登入' : '✘ 尚未登入']]
  if (st.account) rows.push(['帳號', st.account])
  if (st.method) rows.push(['驗證方式', st.method])
  if (st.detail) rows.push(['詳細資訊', st.detail])

  let infoHtml = `<div class="kv-grid">${rows
    .map(([k, v]) => `<div class="kv-k">${esc(k)}</div><div class="kv-v">${esc(v)}</div>`)
    .join('')}</div>`
  if (!st.account && !st.detail && st.raw.trim()) {
    infoHtml += `<pre class="drawer-pre" style="margin-top:8px">${esc(st.raw)}</pre>`
  }

  const actions =
    c.provider === 'claude'
      ? [
          { id: 'login-default', label: '透過瀏覽器登入 (Claude 訂閱)', primary: true },
          { id: 'login-console', label: 'Console API 登入' },
          { id: 'login-sso', label: 'SSO 登入' },
          { id: 'login-terminal', label: '終端機登入' },
          ...(st.loggedIn ? [{ id: 'auth-logout', label: '登出' }] : []),
          { id: 'auth-refresh', label: '重新檢查' }
        ]
      : c.provider === 'opencode'
        ? [
            { id: 'login-terminal', label: '開啟登入精靈（終端機）', primary: true },
            { id: 'logout-terminal', label: '登出帳號（終端機）' },
            { id: 'auth-refresh', label: '重新檢查狀態' }
          ]
        : [
            {
              id: 'login-default',
              label: c.provider === 'agy' ? '透過瀏覽器登入 (Google OAuth)' : '透過瀏覽器登入',
              primary: true
            },
            { id: 'login-terminal', label: '終端機登入' },
            ...(st.loggedIn ? [{ id: 'auth-logout', label: '登出' }] : []),
            { id: 'auth-refresh', label: '重新檢查' }
          ]

  setDrawer({
    chatKey: c.key,
    id: 'login',
    kind: 'info',
    title: `${providerName(c.provider)} 帳號與登入`,
    sub: st.loggedIn ? '帳號已驗證，可直接對話' : '尚未登入或授權已過期，請選擇登入方式',
    infoHtml,
    copyText: st.raw,
    index: 0,
    actions
  })
}

async function runLoginFlow(c: ChatViewState, mode?: string): Promise<void> {
  if (c.provider === 'opencode') {
    await api.openAuthTerminal('opencode', 'login', [], c.cwd)
    showToast('已在系統終端機開啟 OpenCode 登入精靈')
    await openLoginDrawer(c)
    return
  }

  setDrawer({
    chatKey: c.key,
    id: 'login-running',
    kind: 'info',
    title: `${providerName(c.provider)} 登入中…`,
    sub: '正在啟動瀏覽器登入流程，請在自動開啟的瀏覽器中完成驗證',
    infoHtml: `<div style="padding:8px 2px;color:var(--muted);line-height:1.55">
      瀏覽器驗證完成後，此視窗會自動更新登入狀態。<br/>
      若瀏覽器沒有自動開啟，可點擊下方「改用終端機登入」。
    </div>`,
    index: 0,
    actions: [
      { id: 'login-terminal', label: '改用終端機登入' },
      { id: 'cancel-login', label: '取消登入' }
    ]
  })

  const res = await api.cliLogin(c.provider, mode, c.cwd)
  if (!ui.activeDrawer || ui.activeDrawer.chatKey !== c.key || ui.activeDrawer.id !== 'login-running') return

  if (res.code === 0) {
    void ensureCapabilities(c.provider, true)
    void detectClis(true)
    showToast(`已成功登入 ${providerName(c.provider)}`)
    await openLoginDrawer(c)
    return
  }

  const out = res.output || `登入未完成（code ${res.code}）`
  setDrawer({
    chatKey: c.key,
    id: 'login-result',
    kind: 'info',
    title: `${providerName(c.provider)} 登入結果`,
    infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
    copyText: out,
    index: 0,
    actions: [
      { id: 'auth-refresh', label: '重新檢查狀態', primary: true },
      { id: 'login-terminal', label: '改用終端機登入' }
    ]
  })
}

export async function runLogoutFlow(c: ChatViewState): Promise<void> {
  if (c.provider === 'opencode') {
    await api.openAuthTerminal('opencode', 'logout', [], c.cwd)
    showToast('已在系統終端機開啟 OpenCode 登出選單')
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'logout',
    kind: 'info',
    title: `${providerName(c.provider)} 登出中…`,
    loading: true,
    index: 0
  })
  const res = await api.cliLogout(c.provider, c.cwd)
  if (!ui.activeDrawer || ui.activeDrawer.chatKey !== c.key || ui.activeDrawer.id !== 'logout') return
  showToast(res.code === 0 ? `已登出 ${providerName(c.provider)}` : `登出失敗：${res.output}`, res.code !== 0)
  await openLoginDrawer(c)
}

export async function openDoctorDrawer(c: ChatViewState): Promise<void> {
  setDrawer({
    chatKey: c.key,
    id: 'doctor',
    kind: 'info',
    title: 'CLI Doctor',
    sub: `檢查 ${providerName(c.provider)} 環境健康狀態中…`,
    loading: true,
    index: 0
  })
  const args = c.provider === 'claude' ? ['doctor'] : ['--version']
  const res = await api.runCliCommand(c.provider, args, c.cwd)
  if (!ui.activeDrawer || ui.activeDrawer.chatKey !== c.key || ui.activeDrawer.id !== 'doctor') return
  let extra = ''
  if (c.provider === 'agy') {
    const u = await api.runCliCommand('agy', ['usage'], c.cwd)
    extra = `\n\n--- Quota ---\n${u.output}`
  }
  const out = (res.output || 'OK') + extra
  setDrawer({
    chatKey: c.key,
    id: 'doctor',
    kind: 'info',
    title: `${providerName(c.provider)} Doctor`,
    infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
    copyText: out,
    index: 0,
    actions: [
      { id: 'doctor-refresh', label: '重新檢查', primary: true },
      { id: 'copy', label: '複製報告' }
    ]
  })
}

export async function openAgentsDrawer(c: ChatViewState): Promise<void> {
  if (!PROVIDERS[c.provider].supportsAgentsCmd) {
    showToast(`${providerName(c.provider)} CLI 不提供 agents 列表指令`, true)
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'agents',
    kind: 'info',
    title: 'Agents',
    sub: '讀取中…',
    loading: true,
    index: 0
  })
  const res = await api.runCliCommand(c.provider, ['agents'], c.cwd)
  if (!ui.activeDrawer || ui.activeDrawer.chatKey !== c.key || ui.activeDrawer.id !== 'agents') return
  const out = res.output || '目前沒有自訂或執行中的 Agents。'
  setDrawer({
    chatKey: c.key,
    id: 'agents',
    kind: 'info',
    title: `${providerName(c.provider)} Agents`,
    infoHtml: `<pre class="drawer-pre">${esc(out)}</pre>`,
    copyText: out,
    index: 0,
    actions: [{ id: 'copy', label: '複製內容' }]
  })
}

export async function openSkillsDrawer(c: ChatViewState): Promise<void> {
  await ensureSkillsLoaded(c)
  const skills = c.skills.filter((s) => s.source !== 'command')
  if (skills.length === 0) {
    showToast('此專案與本機尚未發現任何自訂 Skills')
    return
  }
  const choices: PickerChoice[] = skills.map((s) => ({
    kind: 'skill',
    value: s.name,
    label: `/${s.name}`,
    description: s.description || s.source
  }))
  setDrawer({
    chatKey: c.key,
    id: 'skills',
    kind: 'picker',
    pickerKind: 'skill',
    title: 'Skills',
    sub: `${skills.length} 個可用 Skill（點選或按 Enter 帶入輸入框）`,
    choices,
    index: 0
  })
}

export async function openChangelogDrawer(c: ChatViewState): Promise<void> {
  if (c.provider !== 'agy') {
    const st = cliStatuses[c.provider]
    setDrawer({
      chatKey: c.key,
      id: 'changelog',
      kind: 'info',
      title: `${providerName(c.provider)} 版本資訊`,
      infoHtml: `<pre class="drawer-pre">版本：${esc(st?.version || '未知')}</pre>`,
      index: 0,
      actions: [{ id: 'open-terminal', label: '在終端機開啟' }]
    })
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'changelog',
    kind: 'info',
    title: 'Antigravity Changelog',
    sub: '讀取更新紀錄中…',
    loading: true,
    index: 0
  })
  const res = await api.runCliCommand('agy', ['changelog'], c.cwd)
  if (!ui.activeDrawer || ui.activeDrawer.chatKey !== c.key || ui.activeDrawer.id !== 'changelog') return
  const preview = res.output.split('\n').slice(0, 180).join('\n')
  setDrawer({
    chatKey: c.key,
    id: 'changelog',
    kind: 'info',
    title: 'Antigravity Changelog',
    infoHtml: `<pre class="drawer-pre">${esc(preview || '無資料')}</pre>`,
    copyText: preview,
    index: 0,
    actions: [{ id: 'copy', label: '複製紀錄' }]
  })
}

export async function openConfigDrawer(c: ChatViewState): Promise<void> {
  setDrawer({
    chatKey: c.key,
    id: 'config',
    kind: 'info',
    title: `${providerName(c.provider)} 設定檔`,
    sub: '讀取中…',
    loading: true,
    index: 0
  })
  const cfg = await api.readCliConfig(c.provider)
  if (!ui.activeDrawer || ui.activeDrawer.chatKey !== c.key || ui.activeDrawer.id !== 'config') return
  setDrawer({
    chatKey: c.key,
    id: 'config',
    kind: 'info',
    title: `${providerName(c.provider)} 設定檔`,
    sub: cfg.path,
    infoHtml: `<pre class="drawer-pre">${esc(cfg.exists ? cfg.content : '尚未建立設定檔')}</pre>`,
    copyText: cfg.content,
    configPath: cfg.path,
    index: 0,
    actions: [
      { id: 'reveal-config', label: '開啟檔案所在資料夾', primary: true },
      { id: 'copy', label: '複製內容' }
    ]
  })
}

export async function openHelpDrawer(c: ChatViewState): Promise<void> {
  await ensureSkillsLoaded(c)
  const cmds = c.skills.filter((s) => s.source === 'command')
  const choices: PickerChoice[] = cmds.map((s) => ({
    kind: 'help',
    value: s.name,
    label: `/${s.name}${s.argsHint ? ` ${s.argsHint}` : ''}`,
    description: s.description
  }))
  setDrawer({
    chatKey: c.key,
    id: 'help',
    kind: 'picker',
    pickerKind: 'help',
    title: `${providerName(c.provider)} 指令一覽`,
    sub: '點選或按 Enter 執行 · 拖曳檔案可自動貼上路徑 · 點擊網址直接開啟',
    choices,
    index: 0
  })
}

export async function handleDrawerAction(actId: string): Promise<void> {
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  const d = ui.activeDrawer
  if (!c || !d) return
  if (actId === 'copy' && d.copyText) {
    api.copyText(d.copyText)
    showToast('已複製到剪貼簿')
  } else if (actId === 'orch-save' && d.orchDraft) {
    commitOrchestratorSelection(c, d.orchDraft)
  } else if (actId === 'orch-all-models') {
    await openModelDrawer(c)
  } else if (actId === 'mcp-refresh' || actId === 'mcp-back') {
    await openMcpDrawer(c, '')
  } else if (actId === 'plugins-refresh' || actId === 'plugins-back') {
    await openPluginsDrawer(c, '')
  } else if (actId === 'usage-refresh') {
    await openUsageDrawer(c)
  } else if (actId === 'doctor-refresh') {
    await openDoctorDrawer(c)
  } else if (actId === 'reveal-config' && d.configPath) {
    api.revealFolder(d.configPath)
  } else if (actId === 'open-terminal') {
    closeDrawer()
    await api.openInTerminal(c.provider, c.sessionId, c.cwd)
    showToast(`已在系統終端機開啟 ${providerName(c.provider)}`)
  } else if (actId === 'open-login' || actId === 'auth-refresh') {
    await openLoginDrawer(c)
  } else if (actId === 'login-default') {
    await runLoginFlow(c)
  } else if (actId === 'login-console') {
    await runLoginFlow(c, 'console')
  } else if (actId === 'login-sso') {
    await runLoginFlow(c, 'sso')
  } else if (actId === 'cancel-login') {
    await api.cancelCliLogin(c.provider)
    await openLoginDrawer(c)
  } else if (actId === 'login-terminal') {
    if (ui.activeDrawer?.id === 'login-running') await api.cancelCliLogin(c.provider)
    await api.openAuthTerminal(c.provider, 'login', [], c.cwd)
    showToast(`已在系統終端機開啟 ${providerName(c.provider)} 登入`)
  } else if (actId === 'logout-terminal') {
    await api.openAuthTerminal(c.provider, 'logout', [], c.cwd)
    showToast(`已在系統終端機開啟 ${providerName(c.provider)} 登出`)
  } else if (actId === 'auth-logout') {
    await runLogoutFlow(c)
  }
}

export function handleDrawerKeydown(ev: KeyboardEvent): boolean {
  if (ev.isComposing || ev.keyCode === 229) return false
  if (!slashMenuEl.hidden) return false
  if (
    !$('new-modal').hidden ||
    !$('rename-modal').hidden ||
    !$('clean-modal').hidden ||
    !$('confirm-modal').hidden
  )
    return false

  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  const d = ui.activeDrawer
  if (!c || !d || d.chatKey !== c.key) return false

  const ae = document.activeElement
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) {
    if (ae !== composerInput || composerInput.value.trim() !== '') return false
  }

  if (ev.key === 'Escape') {
    ev.preventDefault()
    cancelDrawer(c)
    return true
  }

  if (d.kind === 'orchestrator' && d.orchDraft) {
    if (ev.key === 'Tab') {
      ev.preventDefault()
      d.orchField = (((d.orchField ?? 0) + (ev.shiftKey ? 3 : 1)) % 4) as 0 | 1 | 2 | 3
      renderDrawer()
      return true
    }
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      ev.preventDefault()
      stepOrchField(c, ev.key === 'ArrowRight' ? 1 : -1)
      return true
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault()
      if (ev.repeat || (d.openedAt && Date.now() - d.openedAt < 300)) return true
      commitOrchestratorSelection(c, d.orchDraft)
      return true
    }
    return false
  }

  if (d.kind === 'picker' && d.choices && d.choices.length > 0) {
    const total = d.choices.length
    const activeChoice = d.choices[d.index]
    const inOrch = d.pickerKind === 'model' && activeChoice?.value === 'orchestrator' && Boolean(d.orchDraft)

    if (inOrch && ev.key === 'Tab') {
      ev.preventDefault()
      d.orchField = (((d.orchField ?? 0) + (ev.shiftKey ? 3 : 1)) % 4) as 0 | 1 | 2 | 3
      renderDrawer()
      return true
    }
    if (inOrch && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      ev.preventDefault()
      stepOrchField(c, ev.key === 'ArrowRight' ? 1 : -1)
      return true
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      updateDrawerSelection((d.index + (ev.key === 'ArrowDown' ? 1 : -1) + total) % total)
      return true
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault()
      if (ev.repeat || (d.openedAt && Date.now() - d.openedAt < 300)) return true
      void chooseDrawerChoice(c, d.index)
      return true
    }
    if (/^[1-9]$/.test(ev.key) && Number(ev.key) <= total) {
      ev.preventDefault()
      void chooseDrawerChoice(c, Number(ev.key) - 1)
      return true
    }
  }
  return false
}
