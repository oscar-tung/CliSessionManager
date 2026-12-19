import type { ChatMessage, OrchestratorSelection, ProviderId, SessionInfo, ToolCallItem } from '../../shared/types'
import { closeDrawer } from './drawer'
import { esc, injectStreamCursor, renderMarkdown } from './markdown'
import { renderSidebar } from './sidebar'
import { hideSlashMenu } from './slash'
import {
  $,
  activeKeyByProvider,
  api,
  autoGrowComposer,
  capabilities,
  chatKeyFor,
  chatPaneEl,
  chats,
  composerInput,
  defaultModeFor,
  findCurrentModelOption,
  findSession,
  formatOrchSummary,
  isInstalled,
  isOrchestratorActive,
  messagesEl,
  modePill,
  orchPill,
  permCardEl,
  providerName,
  resolveOrchSelection,
  selEffort,
  selModel,
  shortPath,
  showToast,
  ui,
  type ChatViewState
} from './state'

export function syncComposerControls(c: ChatViewState): void {
  const cap = capabilities[c.provider]
  const defModelText = cap?.defaultModel ? `預設 (${cap.defaultModel})` : '模型：CLI 預設'
  const models = cap?.models ?? []

  let modelOptsHtml = `<option value="">${esc(defModelText)}</option>`
  const hasCustomModel = c.model && !models.some((m) => m.id === c.model)
  if (hasCustomModel) {
    modelOptsHtml += `<option value="${esc(c.model)}">${esc(c.model)}</option>`
  }
  for (const m of models) {
    modelOptsHtml += `<option value="${esc(m.id)}">${esc(m.name)}</option>`
  }
  selModel.innerHTML = modelOptsHtml
  selModel.value = c.model

  if (isOrchestratorActive(c)) {
    selEffort.hidden = true
    c.orchestrator = resolveOrchSelection(cap, c.orchestrator)
    orchPill.hidden = false
    orchPill.textContent = formatOrchSummary(cap, c.orchestrator, true)
    orchPill.title = `${formatOrchSummary(cap, c.orchestrator, false)}（點擊調整）`
  } else {
    orchPill.hidden = true
    const activeModel = findCurrentModelOption(cap, c.model)
    const supportedEfforts = activeModel?.efforts
    if (!supportedEfforts || supportedEfforts.length === 0) {
      selEffort.hidden = true
    } else {
      selEffort.hidden = false
      const defEff = activeModel?.defaultEffort || cap?.defaultEffort
      let effHtml = `<option value="">${esc(defEff ? `思考：預設 (${defEff})` : '思考：預設')}</option>`
      for (const e of supportedEfforts) {
        effHtml += `<option value="${esc(e)}">思考：${esc(e)}</option>`
      }
      selEffort.innerHTML = effHtml
      selEffort.value = supportedEfforts.includes(c.effort) ? c.effort : ''
    }
  }

  const curMode = c.mode || defaultModeFor(c.provider)
  modePill.hidden = false
  modePill.textContent = `mode: ${curMode}`
  modePill.title = '點擊切換模式，或按 Shift+Tab 循環切換'
  modePill.dataset.modeKind =
    curMode === 'plan'
      ? 'plan'
      : curMode === 'acceptEdits' || curMode === 'accept-edits'
        ? 'accept'
        : curMode === 'auto' || curMode === 'full-auto' || curMode === 'build'
          ? 'auto'
          : curMode === 'bypassPermissions' || curMode === 'bypass'
            ? 'bypass'
            : 'default'
}

export function renderHeaderAndComposerState(): void {
  const header = $('header')
  const empty = $('empty')
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!c) {
    header.hidden = true
    chatPaneEl.hidden = true
    empty.hidden = false
    return
  }
  header.hidden = false
  chatPaneEl.hidden = false
  empty.hidden = true

  syncComposerControls(c)

  const s = findSession(c.key)
  const title = s?.title ?? c.title
  $('h-title').textContent = title
  $('h-sub').textContent = [
    providerName(c.provider),
    c.cwd ? shortPath(c.cwd) : '',
    s?.id ?? c.sessionId ?? '新對話',
    `mode: ${c.mode || defaultModeFor(c.provider)}`,
    c.running ? '執行中…' : ''
  ]
    .filter(Boolean)
    .join(' · ')

  const pinBtn = $('btn-pin') as HTMLButtonElement
  const renameBtn = $('btn-rename') as HTMLButtonElement
  const delBtn = $('btn-delete') as HTMLButtonElement
  const termBtn = $('btn-terminal') as HTMLButtonElement
  pinBtn.hidden = !s
  renameBtn.hidden = !s
  delBtn.hidden = !s
  termBtn.disabled = !isInstalled(c.provider)
  if (s) {
    pinBtn.classList.toggle('active', Boolean(s.pinned))
    pinBtn.title = s.pinned ? '取消釘選' : '釘選到最上方'
  }

  const installed = isInstalled(c.provider)
  composerInput.disabled = !installed
  composerInput.placeholder = installed
    ? '輸入訊息，或輸入 / 執行指令與 Skill（如 /model、/mode、/effort、/compact）…'
    : `尚未安裝 ${providerName(c.provider)}，目前僅供瀏覽歷史紀錄`

  const sendBtn = $('btn-send') as HTMLButtonElement
  const stopBtn = $('btn-stop') as HTMLButtonElement
  stopBtn.hidden = !c.running
  sendBtn.hidden = c.running
  sendBtn.disabled = !installed
  renderPermissionCard(c)
}

export function renderPermissionCard(c: ChatViewState | undefined): void {
  const req = c?.pendingPerm
  if (!c || !req) {
    permCardEl.hidden = true
    permCardEl.innerHTML = ''
    return
  }
  permCardEl.hidden = false
  const btnsHtml = req.options
    .map((opt) => {
      const cls =
        opt.kind === 'allow_once'
          ? 'allow'
          : opt.kind === 'allow_always'
            ? 'always'
            : 'deny'
      return `<button type="button" class="perm-btn ${cls}" data-opt-id="${esc(opt.optionId)}">${esc(opt.name)}</button>`
    })
    .join('')
  const hasAlways = req.options.some((o) => o.kind === 'allow_always')
  const hintText = hasAlways ? 'Y / Enter 允許 · A / Shift+Tab 總是允許 · N / Esc 拒絕' : 'Y / Enter 允許 · N / Esc 拒絕'
  permCardEl.innerHTML = `
    <div class="perm-head">
      <span class="perm-badge">${esc(req.toolName)}</span>
      <span class="perm-title">${esc(req.title)}</span>
    </div>
    ${req.detail ? `<pre class="perm-detail">${esc(req.detail)}</pre>` : ''}
    <div class="perm-btns">
      ${btnsHtml}
      <span class="perm-hint">${hintText}</span>
    </div>
  `
}

export function cycleChatMode(c: ChatViewState): void {
  const modes = capabilities[c.provider]?.modes ?? []
  if (modes.length === 0) return
  const cur = c.mode || defaultModeFor(c.provider)
  const idx = modes.findIndex((m) => m.id === cur)
  const next = modes[(idx >= 0 ? idx + 1 : 0) % modes.length]
  c.mode = next.id
  renderHeaderAndComposerState()
  showToast(`模式已切換：${next.id}${next.description ? `（${next.description}）` : ''}`)
}

export function handlePermissionShortcut(ev: KeyboardEvent): boolean {
  if (!$('confirm-modal').hidden) return false
  if (!ui.activeKey) return false
  const c = chats.get(ui.activeKey)
  const req = c?.pendingPerm
  if (!c || !req) return false
  if (ev.isComposing || ev.keyCode === 229) return false
  const inComposer = ev.target === composerInput
  if (inComposer && composerInput.value.trim() !== '') return false

  let targetKind: 'allow' | 'always' | 'deny' | null = null
  if (ev.key === 'a' || ev.key === 'A' || (ev.key === 'Tab' && ev.shiftKey)) {
    targetKind = 'always'
  } else if (ev.key === 'y' || ev.key === 'Y' || (ev.key === 'Enter' && !ev.shiftKey)) {
    targetKind = 'allow'
  } else if (ev.key === 'n' || ev.key === 'N' || ev.key === 'Escape') {
    targetKind = 'deny'
  }
  if (!targetKind) return false

  const opt =
    targetKind === 'always'
      ? req.options.find((o) => o.kind === 'allow_always')
      : targetKind === 'allow'
        ? req.options.find((o) => o.kind === 'allow_once') || req.options.find((o) => o.kind === 'allow_always')
        : req.options.find((o) => o.kind === 'reject_once') || req.options.find((o) => o.kind === 'reject_always')
  if (!opt) return false

  ev.preventDefault()
  c.pendingPerm = undefined
  renderPermissionCard(c)
  void api.replyPermission(c.key, req.requestId, opt.optionId)
  return true
}

export function renderMessages(scrollToBottom = false): void {
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!c) return

  if (!c.loaded) {
    messagesEl.innerHTML = `<div class="cli-stream"><div class="chat-empty-hint">載入對話紀錄中…</div></div>`
    return
  }
  if (c.messages.length === 0) {
    messagesEl.innerHTML = `<div class="cli-stream"><div class="chat-empty-hint">❯ 輸入訊息開始對話，或輸入 / 查看指令與 Skills（/model · /mode · /effort · /compact）</div></div>`
    return
  }

  let html = `<div class="cli-stream">`
  for (const m of c.messages) {
    if (m.role === 'user') {
      html += `<div class="cli-user"><span class="prompt-glyph">❯</span><div class="prompt-text">${esc(
        m.text
      )}</div></div>`
    } else if (m.role === 'system') {
      html += renderSystemRow(m)
    } else {
      html += `<div class="cli-assistant" data-mid="${esc(m.id)}">${renderAssistantInner(m)}</div>`
    }
  }
  html += `</div>`

  const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 90
  messagesEl.innerHTML = html
  if (scrollToBottom || nearBottom) {
    messagesEl.scrollTop = messagesEl.scrollHeight
  }
}

export function renderOrchFieldOpts(
  fieldIdx: number,
  options: { value: string; label: string }[],
  selectedVal: string
): string {
  return options
    .map((opt) => {
      const sel = opt.value === selectedVal
      return `<button type="button" class="orch-opt ${sel ? 'selected' : ''}" data-orch-field="${fieldIdx}" data-orch-val="${esc(
        opt.value
      )}">${sel ? `[${esc(opt.label)}]` : esc(opt.label)}</button>`
    })
    .join('')
}

function renderSystemRow(m: ChatMessage): string {
  return `<div class="cli-system ${m.isError ? 'is-err' : ''}" data-mid="${esc(m.id)}">
    <div class="cli-system-line"><span class="elbow">⎿</span><span>${esc(m.text)}</span></div></div>`
}

function summarizeTools(tools: ToolCallItem[]): { text: string; errCount: number } {
  let read = 0
  let search = 0
  let edit = 0
  let cmd = 0
  let other = 0
  let errCount = 0
  for (const t of tools) {
    if (t.status === 'error') errCount++
    if (/^(read_file|view_file|read|list_dir|ls|notebookread)$/i.test(t.name)) read++
    else if (/^(grep_search|grep|glob|find_by_name|search_web|websearch|webfetch|read_url_content)$/i.test(t.name)) search++
    else if (/^(edit_file|write_file|replace_file_content|multi_replace_file_content|edit|write|notebookedit|file_change)$/i.test(t.name)) edit++
    else if (/^(run_command|bash|command_execution|send_command_input|command_status)$/i.test(t.name)) cmd++
    else other++
  }
  const parts: string[] = []
  if (read) parts.push(`讀取 ${read} 個檔案`)
  if (search) parts.push(`搜尋 ${search} 次`)
  if (edit) parts.push(`編輯 ${edit} 個檔案`)
  if (cmd) parts.push(`執行 ${cmd} 次指令`)
  if (other) parts.push(`其他操作 ${other} 次`)
  return { text: parts.join('、') || `執行 ${tools.length} 項操作`, errCount }
}

function renderToolLine(t: ToolCallItem): string {
  const argText = t.summary ? `(${t.summary})` : ''
  return `<div class="cli-tool-line ${t.status}" title="${esc(t.name + argText)}">
    <span class="t-bullet">●</span>
    <span class="t-call"><span class="t-fn">${esc(t.name)}</span><span class="t-arg">${esc(argText)}</span></span>
  </div>`
}

function renderToolsSummaryGroup(tools: ToolCallItem[]): string {
  const { text, errCount } = summarizeTools(tools)
  return `<details class="cli-tools-group"><summary><span class="tg-dot ${errCount ? 'err' : ''}">●</span><span>${esc(
    text
  )}</span><span class="tg-meta">（共 ${tools.length} 步${
    errCount ? ` · ${errCount} 失敗` : ''
  }，點擊展開）</span></summary><div class="cli-tools-list">${tools.map(renderToolLine).join('')}</div></details>`
}

export type StreamUpdateKind = 'thought' | 'tools' | 'text' | 'all'

const revealPos = new WeakMap<ChatMessage, number>()
let activeStreamAnim: { chat: ChatViewState; msg: ChatMessage } | null = null
let streamRaf = 0

function advanceIndex(text: string, cur: number, step: number): number {
  let next = Math.min(text.length, cur + step)
  if (next > 0 && next < text.length) {
    const prevCode = text.charCodeAt(next - 1)
    const nextCode = text.charCodeAt(next)
    if (prevCode >= 0xd800 && prevCode <= 0xdbff && nextCode >= 0xdc00 && nextCode <= 0xdfff) {
      next += 1
    }
  }
  return next
}

function renderThoughtHtml(m: ChatMessage): string {
  if (!m.thinking) return ''
  const lineCount = m.thinking.split('\n').length
  return `<details class="cli-thought"><summary>✻ Thought (${lineCount} lines, click to expand)</summary><div class="thought-body">${esc(
    m.thinking
  )}</div></details>`
}

function renderToolsHtml(m: ChatMessage): string {
  if (!m.tools || m.tools.length === 0) return ''
  if (m.streaming) {
    const completed = m.tools.filter((t) => t.status !== 'running')
    const active = m.tools.filter((t) => t.status === 'running')
    let out = ''
    if (completed.length > 0) out += renderToolsSummaryGroup(completed)
    if (active.length > 0) out += `<div class="cli-tools-list">${active.map(renderToolLine).join('')}</div>`
    return out
  }
  if (m.tools.length === 1) {
    return `<div class="cli-tools-list">${renderToolLine(m.tools[0])}</div>`
  }
  return renderToolsSummaryGroup(m.tools)
}

function renderResponseHtml(m: ChatMessage, displayedText: string, showCursor: boolean): string {
  if (!displayedText) return ''
  let body = renderMarkdown(displayedText, Boolean(m.streaming || showCursor))
  if (showCursor) body = injectStreamCursor(body)
  return `<div class="cli-response-row"><span class="r-bullet">●</span><div class="cli-response-body md-body">${body}</div></div>`
}

function renderFootHtml(m: ChatMessage, displayedText: string, showCursor: boolean): string {
  if (m.streaming) {
    if (!displayedText) {
      return `<div class="streaming-indicator"><span class="pulse-dot"></span><span>Thinking…</span></div>`
    }
    return ''
  }
  if (showCursor) return ''
  if (m.model) {
    return `<div class="cli-turn-foot">${esc(m.model)}</div>`
  }
  return ''
}

function renderAssistantInner(m: ChatMessage, displayedText?: string, showCursor?: boolean): string {
  const pos = revealPos.get(m)
  const text = displayedText !== undefined ? displayedText : m.streaming && pos !== undefined ? m.text.slice(0, Math.min(pos, m.text.length)) : m.text
  const cursor = showCursor !== undefined ? showCursor : Boolean(m.streaming && text.length > 0)
  return (
    `<div class="slot-thought">${renderThoughtHtml(m)}</div>` +
    `<div class="slot-tools">${renderToolsHtml(m)}</div>` +
    `<div class="slot-response">${renderResponseHtml(m, text, cursor)}</div>` +
    `<div class="slot-foot">${renderFootHtml(m, text, cursor)}</div>`
  )
}

function replaceSlotPreservingDetails(slot: HTMLElement | null, html: string): void {
  if (!slot) return
  const wasOpen = slot.querySelector('details')?.open ?? false
  slot.innerHTML = html
  if (wasOpen) {
    const details = slot.querySelector('details')
    if (details) details.open = true
  }
}

function updateAssistantSlots(
  el: HTMLElement,
  msg: ChatMessage,
  displayedText: string,
  showCursor: boolean,
  kind: StreamUpdateKind
): void {
  if (kind === 'thought' || kind === 'all') {
    replaceSlotPreservingDetails(el.querySelector<HTMLElement>('.slot-thought'), renderThoughtHtml(msg))
  }
  if (kind === 'tools' || kind === 'all') {
    replaceSlotPreservingDetails(el.querySelector<HTMLElement>('.slot-tools'), renderToolsHtml(msg))
  }
  if (kind === 'text' || kind === 'all') {
    const slotResponse = el.querySelector<HTMLElement>('.slot-response')
    if (slotResponse) slotResponse.innerHTML = renderResponseHtml(msg, displayedText, showCursor)
    const slotFoot = el.querySelector<HTMLElement>('.slot-foot')
    if (slotFoot) slotFoot.innerHTML = renderFootHtml(msg, displayedText, showCursor)
  }
}

function ensureRevealLoop(): void {
  if (streamRaf) return
  const tick = () => {
    streamRaf = 0
    const anim = activeStreamAnim
    if (!anim) return
    const { chat, msg } = anim
    if (chat.key !== ui.activeKey) {
      revealPos.set(msg, msg.text.length)
      activeStreamAnim = null
      return
    }
    let revealed = revealPos.get(msg) ?? 0
    const backlog = msg.text.length - revealed
    if (backlog > 0) {
      const step = msg.streaming ? Math.max(1, Math.min(18, Math.ceil(backlog / 8))) : Math.max(4, Math.ceil(backlog / 4))
      revealed = advanceIndex(msg.text, revealed, step)
      revealPos.set(msg, revealed)
    }
    const stillDraining = revealed < msg.text.length
    const showCursor = Boolean((msg.streaming || stillDraining) && revealed > 0)
    const displayedText = msg.text.slice(0, revealed)
    const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 100
    const el = messagesEl.querySelector<HTMLElement>(`.cli-assistant[data-mid="${CSS.escape(msg.id)}"]`)
    if (el) {
      updateAssistantSlots(el, msg, displayedText, showCursor, 'text')
      if (nearBottom) messagesEl.scrollTop = messagesEl.scrollHeight
    } else {
      renderMessages(nearBottom)
    }
    if (stillDraining) {
      streamRaf = requestAnimationFrame(tick)
    } else if (!msg.streaming) {
      activeStreamAnim = null
      if (el) {
        updateAssistantSlots(el, msg, msg.text, false, 'all')
      } else {
        renderMessages(false)
      }
    }
  }
  streamRaf = requestAnimationFrame(tick)
}

export function flushStreamingAnimation(): void {
  if (streamRaf) {
    cancelAnimationFrame(streamRaf)
    streamRaf = 0
  }
  if (activeStreamAnim) {
    revealPos.set(activeStreamAnim.msg, activeStreamAnim.msg.text.length)
    activeStreamAnim = null
  }
}

export function scheduleUpdateStreamingMessage(chat: ChatViewState, msg: ChatMessage, kind: StreamUpdateKind = 'all'): void {
  if (chat.key !== ui.activeKey) {
    if (kind === 'text' || kind === 'all') {
      revealPos.set(msg, msg.text.length)
    }
    return
  }
  if (!revealPos.has(msg)) {
    revealPos.set(msg, kind === 'text' ? 0 : msg.text.length)
  }
  const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 100
  const el = messagesEl.querySelector<HTMLElement>(`.cli-assistant[data-mid="${CSS.escape(msg.id)}"]`)

  if (!el) {
    renderMessages(nearBottom)
  } else if (kind === 'thought' || kind === 'tools' || kind === 'all') {
    const revealed = revealPos.get(msg) ?? 0
    const displayedText = msg.text.slice(0, revealed)
    const showCursor = Boolean((msg.streaming || revealed < msg.text.length) && revealed > 0)
    updateAssistantSlots(el, msg, displayedText, showCursor, kind)
    if (nearBottom) messagesEl.scrollTop = messagesEl.scrollHeight
  }

  if (kind === 'text' || kind === 'all') {
    if ((revealPos.get(msg) ?? 0) < msg.text.length) {
      activeStreamAnim = { chat, msg }
      ensureRevealLoop()
    }
  }
}

export function finishStreamingMessage(chat: ChatViewState, msg: ChatMessage): void {
  if (chat.key !== ui.activeKey) {
    revealPos.set(msg, msg.text.length)
    return
  }
  const revealed = revealPos.get(msg) ?? msg.text.length
  if (revealed < msg.text.length) {
    activeStreamAnim = { chat, msg }
    ensureRevealLoop()
  } else {
    activeStreamAnim = null
    const el = messagesEl.querySelector<HTMLElement>(`.cli-assistant[data-mid="${CSS.escape(msg.id)}"]`)
    if (el) {
      updateAssistantSlots(el, msg, msg.text, false, 'all')
    } else {
      renderMessages(false)
    }
  }
}

export function createChatState(
  key: string,
  p: ProviderId,
  opts: { sessionId?: string; newSessionId?: string; cwd?: string; title: string; loaded: boolean }
): ChatViewState {
  let savedOrch: OrchestratorSelection | undefined
  if (p === 'agy') {
    try {
      const raw = localStorage.getItem('opt:orch:agy')
      if (raw) savedOrch = JSON.parse(raw) as OrchestratorSelection
    } catch {
      /* ignore */
    }
  }
  return {
    key,
    provider: p,
    sessionId: opts.sessionId,
    newSessionId: opts.newSessionId,
    cwd: opts.cwd,
    title: opts.title,
    messages: [],
    loaded: opts.loaded,
    running: false,
    attention: false,
    draft: '',
    skills: [],
    skillsLoaded: false,
    model: localStorage.getItem(`opt:model:${p}`) || '',
    mode: defaultModeFor(p),
    effort: localStorage.getItem(`opt:effort:${p}`) || '',
    orchestrator: savedOrch
  }
}

export async function ensureSkillsLoaded(c: ChatViewState): Promise<void> {
  if (c.skillsLoaded) return
  c.skillsLoaded = true
  try {
    c.skills = await api.listSkills(c.provider, c.cwd)
  } catch {
    c.skills = []
  }
}

export async function showChat(key: string | null): Promise<void> {
  flushStreamingAnimation()
  if (ui.activeKey && ui.activeKey !== key) {
    const prev = chats.get(ui.activeKey)
    if (prev) prev.draft = composerInput.value
  }
  ui.activeKey = key
  activeKeyByProvider[ui.provider] = key
  closeDrawer()
  const c = key ? chats.get(key) : undefined
  if (!c) {
    hideSlashMenu()
    renderSidebar()
    return
  }
  if (c.attention) c.attention = false
  hideSlashMenu()
  composerInput.value = c.draft
  autoGrowComposer()
  renderSidebar()
  renderMessages(true)
  requestAnimationFrame(() => {
    if (!composerInput.disabled) composerInput.focus()
  })

  void ensureSkillsLoaded(c)

  if (!c.loaded && c.sessionId) {
    try {
      const res = await api.loadTranscript(c.provider, c.sessionId)
      if (!c.cwd && res.cwd) {
        c.cwd = res.cwd
        const s = findSession(c.key)
        if (s && !s.cwd) s.cwd = res.cwd
      }
      if (c.messages.length === 0) c.messages = res.messages
    } catch {
      /* empty */
    }
    c.loaded = true
    if (ui.activeKey === key) {
      renderHeaderAndComposerState()
      renderMessages(true)
    }
  }
}

export function openSession(s: SessionInfo): void {
  const key = chatKeyFor(s)
  let c = chats.get(key)
  if (!c) {
    c = createChatState(key, s.provider, {
      sessionId: s.id,
      cwd: s.cwd,
      title: s.title,
      loaded: false
    })
    chats.set(key, c)
  } else {
    c.title = s.title
    if (s.cwd && !c.cwd) c.cwd = s.cwd
  }
  void showChat(key)
}

export function startNewSession(cwd: string, rememberLast: boolean): void {
  if (rememberLast) localStorage.setItem(`lastCwd:${ui.provider}`, cwd)
  const id = crypto.randomUUID()
  const key = ui.provider === 'claude' ? id : `new-${id}`
  const c = createChatState(key, ui.provider, {
    newSessionId: ui.provider === 'claude' ? id : undefined,
    cwd,
    title: '新對話',
    loaded: true
  })
  chats.set(key, c)
  void showChat(key)
}

export function newSession(): void {
  if (!isInstalled(ui.provider)) return
  $('new-modal').hidden = false
  requestAnimationFrame(() => ($('new-no-folder') as HTMLButtonElement).focus())
}
