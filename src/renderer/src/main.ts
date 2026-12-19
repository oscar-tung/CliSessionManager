import './style.css'
import type { ProviderId, StreamEvent } from '../../shared/types'
import {
  chooseDrawerChoice,
  closeDrawer,
  handleDrawerAction,
  handleDrawerKeydown,
  openModeDrawer,
  openOrchDrawer,
  updateDrawerSelection,
  updateOrchDraftField
} from './drawer'
import {
  cycleChatMode,
  finishStreamingMessage,
  handlePermissionShortcut,
  newSession,
  openSession,
  renderHeaderAndComposerState,
  renderMessages,
  renderPermissionCard,
  scheduleUpdateStreamingMessage,
  showChat,
  startNewSession,
  syncComposerControls
} from './messages'
import {
  batchDeleteSessions,
  closeRenameModal,
  deleteSession,
  exitSelectMode,
  openCleanModal,
  openRenameModal,
  saveRename,
  togglePin
} from './modals'
import { closeProviderMenu, detectClis, refresh, renderProviderMenu, renderSidebar, selectProvider } from './sidebar'
import { applySlashCandidate, discardPendingChat, hideSlashMenu, sendCurrentPrompt, stopChat, updateSlashMenu } from './slash'
import {
  $,
  DEFAULT_FONT_SIZE,
  alias,
  api,
  autoGrowComposer,
  chatPaneEl,
  chats,
  cliDrawerEl,
  cliStatuses,
  collapsed,
  composerInput,
  dropOverlayEl,
  findSession,
  isInstalled,
  listEl,
  messagesEl,
  modePill,
  orchPill,
  permCardEl,
  providerName,
  psMenuEl,
  psTriggerEl,
  quotePath,
  resumeCommand,
  selEffort,
  selModel,
  selectedIds,
  sessions,
  setChatFontSize,
  setStatus,
  showToast,
  slashMenuEl,
  ui,
  visibleSessions,
  type GroupMode
} from './state'

// ---------------------------------------------------------------- stream events
api.onStreamEvent((ev: StreamEvent) => {
  const c = chats.get(ev.key)
  if (!c) return
  let last = c.messages[c.messages.length - 1]
  if (!last || last.role !== 'assistant') {
    last = { id: `a-${Date.now()}`, role: 'assistant', text: '', tools: [], streaming: true }
    c.messages.push(last)
  }

  if (ev.type === 'session') {
    if (ev.sessionId && !c.sessionId) {
      c.sessionId = ev.sessionId
      if (ev.sessionId !== c.key) alias.set(ev.sessionId, c.key)
      if (c.cwd) void api.rememberCwd(c.provider, ev.sessionId, c.cwd)
    }
    if (ev.model && !last.model) last.model = ev.model
    if (ev.skills && ev.skills.length) {
      const existing = new Set(c.skills.map((s) => s.name))
      for (const name of ev.skills) {
        if (name && !existing.has(name)) {
          c.skills.push({ name, source: 'command' })
          existing.add(name)
        }
      }
    }
    scheduleUpdateStreamingMessage(c, last)
    return
  }

  if (ev.type === 'text_delta') {
    last.text += ev.delta
    scheduleUpdateStreamingMessage(c, last, 'text')
    return
  }

  if (ev.type === 'replace_text') {
    if (!last.text || ev.text.length >= last.text.length) {
      last.text = ev.text
      scheduleUpdateStreamingMessage(c, last, 'text')
    }
    return
  }

  if (ev.type === 'thinking_delta') {
    last.thinking = (last.thinking || '') + ev.delta
    scheduleUpdateStreamingMessage(c, last, 'thought')
    return
  }

  if (ev.type === 'tool_start') {
    if (!last.tools) last.tools = []
    const hit = last.tools.find((t) => t.id === ev.id)
    if (hit) {
      if (ev.summary) hit.summary = ev.summary
    } else {
      last.tools.push({ id: ev.id, name: ev.name, summary: ev.summary, status: 'running' })
    }
    scheduleUpdateStreamingMessage(c, last, 'tools')
    return
  }

  if (ev.type === 'tool_done') {
    if (last.tools) {
      const hit = ev.id ? last.tools.find((t) => t.id === ev.id) : last.tools[last.tools.length - 1]
      if (hit) hit.status = ev.isError ? 'error' : 'done'
    }
    scheduleUpdateStreamingMessage(c, last, 'tools')
    return
  }

  if (ev.type === 'permission_request') {
    c.pendingPerm = ev.request
    const isBg = c.key !== ui.activeKey || !document.hasFocus()
    if (isBg) {
      c.attention = true
      if (ui.notifyEnabled) {
        const s = findSession(c.key)
        const title = s?.title ?? c.title
        api.notify(`${providerName(c.provider)} · ${title}`, `需要確認權限：${ev.request.toolName}`, c.key)
      }
    }
    renderSidebar()
    if (c.key === ui.activeKey) renderPermissionCard(c)
    return
  }

  if (ev.type === 'permission_resolved') {
    if (c.pendingPerm?.requestId === ev.requestId) {
      c.pendingPerm = undefined
      if (c.key === ui.activeKey) renderPermissionCard(c)
    }
    return
  }

  if (ev.type === 'mode_changed') {
    c.mode = ev.mode
    if (c.key === ui.activeKey) {
      renderHeaderAndComposerState()
      showToast(`已切換為 ${ev.mode}（本對話自動允許編輯）`)
    }
    return
  }

  if (ev.type === 'error') {
    last.isError = true
    const errLine = `> ⚠️ ${ev.message}`
    last.text = last.text ? `${last.text}\n\n${errLine}` : errLine
    scheduleUpdateStreamingMessage(c, last, 'text')
    return
  }

  if (ev.type === 'done') {
    c.running = false
    c.pendingPerm = undefined
    last.streaming = false
    if (last.tools) {
      for (const t of last.tools) if (t.status === 'running') t.status = 'done'
    }
    const isBg = c.key !== ui.activeKey || !document.hasFocus()
    if (isBg) {
      c.attention = true
      if (ui.notifyEnabled) {
        const s = findSession(c.key)
        const title = s?.title ?? c.title
        api.notify(`${providerName(c.provider)} · ${title}`, last.isError ? '執行發生錯誤' : '已完成回覆', c.key)
      }
    }
    renderSidebar()
    if (c.key === ui.activeKey) finishStreamingMessage(c, last)
    void refresh(c.provider, true)
  }
})

api.onFocusSession((key) => {
  const c = chats.get(key)
  if (!c) return
  if (c.provider !== ui.provider) {
    ui.provider = c.provider
    localStorage.setItem('provider', ui.provider)
  }
  void showChat(key)
})

// ---------------------------------------------------------------- UI events
permCardEl.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.perm-btn')
  if (!btn || !ui.activeKey) return
  const c = chats.get(ui.activeKey)
  const req = c?.pendingPerm
  const optId = btn.dataset.optId
  if (!c || !req || !optId) return
  c.pendingPerm = undefined
  renderPermissionCard(c)
  void api.replyPermission(c.key, req.requestId, optId)
})

slashMenuEl.addEventListener('mousedown', (ev) => {
  const item = (ev.target as HTMLElement).closest<HTMLElement>('.slash-item')
  if (!item) return
  ev.preventDefault()
  const idx = parseInt(item.dataset.idx || '0', 10)
  if (ui.slashItems[idx]) applySlashCandidate(ui.slashItems[idx])
})

$('composer-card').addEventListener('mousedown', (ev) => {
  const target = ev.target as HTMLElement
  if (target.closest('button') || target.closest('select') || target.closest('.mode-pill') || target === composerInput)
    return
  ev.preventDefault()
  if (!composerInput.disabled) composerInput.focus()
})

composerInput.addEventListener('input', () => {
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (c) c.draft = composerInput.value
  if (ui.activeDrawer && composerInput.value.trim() !== '') closeDrawer()
  autoGrowComposer()
  updateSlashMenu()
})

composerInput.addEventListener('keydown', (ev) => {
  if (ev.isComposing || ev.keyCode === 229) return

  if (handlePermissionShortcut(ev)) {
    ev.stopPropagation()
    return
  }

  if (handleDrawerKeydown(ev)) {
    ev.stopPropagation()
    return
  }

  if (!slashMenuEl.hidden && ui.slashItems.length > 0) {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      ui.slashIndex = (ui.slashIndex + 1) % ui.slashItems.length
      updateSlashMenu()
      slashMenuEl.querySelector('.slash-item.active')?.scrollIntoView({ block: 'nearest' })
      return
    }
    if (ev.key === 'ArrowUp') {
      ev.preventDefault()
      ui.slashIndex = (ui.slashIndex - 1 + ui.slashItems.length) % ui.slashItems.length
      updateSlashMenu()
      slashMenuEl.querySelector('.slash-item.active')?.scrollIntoView({ block: 'nearest' })
      return
    }
    if (ev.key === 'Tab') {
      ev.preventDefault()
      const cand = ui.slashItems[ui.slashIndex]
      if (/^\/(model|mode|effort|mcp|plugins|plugin|rename|plan)$/i.test(cand.insert)) {
        hideSlashMenu()
        composerInput.value = `${cand.insert} `
        const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
        if (c) c.draft = composerInput.value
        autoGrowComposer()
        composerInput.focus()
        updateSlashMenu()
      } else {
        applySlashCandidate(cand)
      }
      return
    }
    if (ev.key === 'Tab' && ev.shiftKey) {
    const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
    if (c) {
      ev.preventDefault()
      ev.stopPropagation()
      cycleChatMode(c)
      return
    }
  }

  if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault()
      ev.stopPropagation()
      const raw = composerInput.value.trim().replace(/^／/, '/')
      if (/^\/[A-Za-z0-9_:-]+$/.test(raw)) {
        const exact = ui.slashItems.find((it) => it.name.toLowerCase() === raw.toLowerCase())
        if (
          exact?.submitDirectly ||
          /^\/(model|mode|effort|mcp|plugins|usage|status|doctor|agents|skills|changelog|config|help|login|auth|logout)$/i.test(raw)
        ) {
          void sendCurrentPrompt(raw)
          return
        }
      }
      applySlashCandidate(ui.slashItems[ui.slashIndex])
      return
    }
    if (ev.key === 'Escape') {
      ev.preventDefault()
      hideSlashMenu()
      return
    }
  }

  if (ev.key === 'Tab' && ev.shiftKey) {
    const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
    if (c) {
      ev.preventDefault()
      ev.stopPropagation()
      cycleChatMode(c)
      return
    }
  }

  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault()
    ev.stopPropagation()
    void sendCurrentPrompt()
  }
})

selModel.addEventListener('change', () => {
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!c) return
  c.model = selModel.value
  localStorage.setItem(`opt:model:${c.provider}`, c.model)
  syncComposerControls(c)
})

selEffort.addEventListener('change', () => {
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!c) return
  c.effort = selEffort.value
  localStorage.setItem(`opt:effort:${c.provider}`, c.effort)
})

modePill.addEventListener('click', () => {
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!c) return
  if (ui.activeDrawer?.id === 'mode') closeDrawer()
  else void openModeDrawer(c)
})

orchPill.addEventListener('click', () => {
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!c) return
  if (ui.activeDrawer && (ui.activeDrawer.id === 'orchestrator' || ui.activeDrawer.id === 'model')) closeDrawer()
  else openOrchDrawer(c)
})

cliDrawerEl.addEventListener('click', (ev) => {
  const target = ev.target as HTMLElement
  if (target.closest('.drawer-close')) {
    closeDrawer()
    composerInput.focus()
    return
  }
  const actBtn = target.closest<HTMLButtonElement>('[data-drawer-act]')
  if (actBtn) {
    const act = actBtn.dataset.drawerAct
    if (act) void handleDrawerAction(act)
    composerInput.focus()
    return
  }
  const orchOpt = target.closest<HTMLButtonElement>('.orch-opt')
  if (orchOpt) {
    const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
    const field = Number(orchOpt.dataset.orchField) as 0 | 1 | 2 | 3
    const val = orchOpt.dataset.orchVal ?? ''
    if (c && Number.isFinite(field)) updateOrchDraftField(c, field, val)
    composerInput.focus()
    return
  }
  const orchConfirm = target.closest<HTMLButtonElement>('.orch-confirm')
  if (orchConfirm) {
    const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
    if (c && ui.activeDrawer) void chooseDrawerChoice(c, ui.activeDrawer.index)
    composerInput.focus()
    return
  }
  if (target.closest('.cli-orch-panel')) {
    composerInput.focus()
    return
  }
  const row = target.closest<HTMLElement>('.cli-menu-row')
  if (row) {
    const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
    const idx = Number(row.dataset.pickIdx)
    if (c && ui.activeDrawer && Number.isFinite(idx)) {
      const ch = ui.activeDrawer.choices?.[idx]
      if (ui.activeDrawer.pickerKind === 'model' && ch?.value === 'orchestrator' && idx !== ui.activeDrawer.index) {
        updateDrawerSelection(idx)
      } else {
        void chooseDrawerChoice(c, idx)
      }
    }
    composerInput.focus()
  }
})

document.addEventListener('mousedown', (ev) => {
  if (!ui.activeDrawer) return
  const target = ev.target as HTMLElement
  if (
    target.closest('#cli-drawer') ||
    target.closest('#orch-pill') ||
    target.closest('#mode-pill') ||
    target.closest('#slash-menu') ||
    target.closest('#btn-send')
  ) {
    return
  }
  closeDrawer()
})

document.addEventListener('click', (ev) => {
  if (!psMenuEl.hidden && !(ev.target as HTMLElement).closest('#provider-switcher')) {
    closeProviderMenu()
  }
})

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !psMenuEl.hidden) {
    closeProviderMenu()
  }
  if (ev.defaultPrevented) return
  const target = ev.target as HTMLElement | null
  if (target && target !== composerInput && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
    return
  }
  handlePermissionShortcut(ev)
})

$('btn-send').addEventListener('click', () => void sendCurrentPrompt())
$('btn-stop').addEventListener('click', () => {
  if (ui.activeKey) void stopChat(ui.activeKey)
})

messagesEl.addEventListener('click', (ev) => {
  const target = ev.target as HTMLElement

  const link = target.closest<HTMLAnchorElement>('a[data-ext]')
  if (link) {
    ev.preventDefault()
    const href = link.getAttribute('href')
    if (href && /^https?:\/\//i.test(href)) api.openExternal(href)
    return
  }

  const copyBtn = target.closest<HTMLButtonElement>('.copy-code-btn')
  if (copyBtn) {
    const code = copyBtn.closest('.code-block')?.querySelector('pre code')?.textContent ?? ''
    api.copyText(code)
    copyBtn.textContent = '已複製 ✓'
    setTimeout(() => {
      copyBtn.textContent = '複製'
    }, 1500)
  }
})

// Drag & drop files anywhere in chat pane
let dragDepth = 0
chatPaneEl.addEventListener('dragenter', (ev) => {
  if (!ui.activeKey || composerInput.disabled || !ev.dataTransfer?.types.includes('Files')) return
  ev.preventDefault()
  dragDepth++
  dropOverlayEl.hidden = false
})
chatPaneEl.addEventListener('dragover', (ev) => {
  if (!ui.activeKey || composerInput.disabled || !ev.dataTransfer?.types.includes('Files')) return
  ev.preventDefault()
  ev.dataTransfer.dropEffect = 'copy'
})
chatPaneEl.addEventListener('dragleave', () => {
  if (dragDepth > 0) dragDepth--
  if (dragDepth === 0) dropOverlayEl.hidden = true
})
chatPaneEl.addEventListener('drop', (ev) => {
  dragDepth = 0
  dropOverlayEl.hidden = true
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!c || composerInput.disabled || !ev.dataTransfer?.files.length) return
  ev.preventDefault()
  const paths: string[] = []
  for (const f of Array.from(ev.dataTransfer.files)) {
    const p = api.getPathForFile(f)
    if (p) paths.push(quotePath(p))
  }
  if (paths.length) {
    const inserted = paths.join(' ') + ' '
    const start = composerInput.selectionStart ?? composerInput.value.length
    const end = composerInput.selectionEnd ?? composerInput.value.length
    composerInput.setRangeText(inserted, start, end, 'end')
    c.draft = composerInput.value
    autoGrowComposer()
    composerInput.focus()
  }
})

// Sidebar list clicks
listEl.addEventListener('click', async (ev) => {
  const target = ev.target as HTMLElement

  const niAction = target.closest<HTMLElement>('[data-ni]')?.dataset.ni
  if (niAction === 'copy') {
    const hint = cliStatuses[ui.provider]?.installHint
    if (hint) {
      api.copyText(hint)
      setStatus('已複製安裝指令')
    }
    return
  }
  if (niAction === 'recheck') {
    setStatus('正在重新檢測 CLI…')
    await detectClis(true)
    await refresh(ui.provider)
    return
  }

  const gh = target.closest('.group-h')
  if (gh) {
    const g = gh.parentElement as HTMLElement
    const gid = g.dataset.gid
    if (!gid) return
    g.classList.toggle('collapsed')
    if (g.classList.contains('collapsed')) collapsed.add(gid)
    else collapsed.delete(gid)
    localStorage.setItem('collapsed', JSON.stringify([...collapsed]))
    return
  }

  const item = target.closest<HTMLElement>('.item')
  if (!item) return
  const key = item.dataset.key!
  const action = target.closest<HTMLElement>('[data-action]')?.dataset.action
  if (item.dataset.pending) {
    if (action === 'discard') await discardPendingChat(key)
    else await showChat(key)
    return
  }
  const id = item.dataset.id!
  if (ui.selectMode) {
    if (selectedIds.has(id)) selectedIds.delete(id)
    else selectedIds.add(id)
    renderSidebar()
    return
  }
  const s = sessions[ui.provider].find((x) => x.id === id)
  if (!s) return
  if (action === 'stop') await stopChat(key)
  else if (action === 'delete') await deleteSession(s)
  else openSession(s)
})

listEl.addEventListener('contextmenu', async (ev) => {
  const item = (ev.target as HTMLElement).closest<HTMLElement>('.item')
  if (!item || item.dataset.pending || ui.selectMode) return
  ev.preventDefault()
  const s = sessions[ui.provider].find((x) => x.id === item.dataset.id)
  if (!s) return
  const action = await api.sessionMenu({ pinned: Boolean(s.pinned) })
  if (action === 'open') openSession(s)
  else if (action === 'open-terminal') {
    if (!isInstalled(s.provider)) setStatus(`尚未安裝 ${providerName(s.provider)}`, true)
    else await api.openInTerminal(s.provider, s.id, s.cwd)
  } else if (action === 'pin') await togglePin(s)
  else if (action === 'rename') openRenameModal(s)
  else if (action === 'copy-command') {
    api.copyText(resumeCommand(s))
    setStatus('已複製 resume 指令')
  } else if (action === 'reveal') {
    if (s.cwd) api.revealFolder(s.cwd)
    else setStatus('不知道這個 session 的工作目錄', true)
  } else if (action === 'delete') await deleteSession(s)
})

psTriggerEl.addEventListener('click', (ev) => {
  ev.stopPropagation()
  const opening = psMenuEl.hidden
  if (opening) {
    renderProviderMenu()
    psMenuEl.hidden = false
    psTriggerEl.classList.add('open')
    psTriggerEl.setAttribute('aria-expanded', 'true')
  } else {
    closeProviderMenu()
  }
})

psMenuEl.addEventListener('click', (ev) => {
  const opt = (ev.target as HTMLElement).closest<HTMLButtonElement>('.ps-option')
  if (!opt) return
  const nextProv = opt.dataset.provider as ProviderId
  if (nextProv) selectProvider(nextProv)
})

$('view-switch').addEventListener('click', (ev) => {
  const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('.vs-btn')
  if (!b) return
  ui.groupMode = b.dataset.mode as GroupMode
  localStorage.setItem('groupMode', ui.groupMode)
  renderSidebar()
})

$('btn-new').addEventListener('click', newSession)
$('btn-clean').addEventListener('click', openCleanModal)
$('btn-notify').addEventListener('click', () => {
  ui.notifyEnabled = !ui.notifyEnabled
  localStorage.setItem('notifyEnabled', ui.notifyEnabled ? '1' : '0')
  renderSidebar()
  setStatus(ui.notifyEnabled ? '已開啟桌面通知' : '已靜音桌面通知')
})
$('btn-refresh').addEventListener('click', async () => {
  await detectClis(true)
  await refresh(ui.provider)
})
$('search').addEventListener('input', (ev) => {
  ui.filter = (ev.target as HTMLInputElement).value
  renderSidebar()
})

// batch bar
$('btn-select-all').addEventListener('click', () => {
  const vis = visibleSessions()
  const allSelected = vis.length > 0 && vis.every((s) => selectedIds.has(s.id))
  if (allSelected) selectedIds.clear()
  else for (const s of vis) selectedIds.add(s.id)
  renderSidebar()
})
$('btn-batch-delete').addEventListener('click', () => {
  const targets = sessions[ui.provider].filter((s) => selectedIds.has(s.id))
  void batchDeleteSessions(targets, '手動勾選的 session')
})
$('btn-batch-cancel').addEventListener('click', exitSelectMode)

// header buttons
$('btn-pin').addEventListener('click', () => {
  const s = ui.activeKey ? findSession(ui.activeKey) : undefined
  if (s) void togglePin(s)
})
$('btn-rename').addEventListener('click', () => {
  const s = ui.activeKey ? findSession(ui.activeKey) : undefined
  if (s) openRenameModal(s)
})
$('btn-terminal').addEventListener('click', () => {
  const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
  if (!c || !isInstalled(c.provider)) return
  void api.openInTerminal(c.provider, c.sessionId, c.cwd)
})
$('btn-delete').addEventListener('click', () => {
  const s = ui.activeKey ? findSession(ui.activeKey) : undefined
  if (s) void deleteSession(s)
})

// new session modal
$('new-no-folder').addEventListener('click', async () => {
  $('new-modal').hidden = true
  const cwd = await api.ensureScratchDir()
  startNewSession(cwd, false)
})
$('new-pick-folder').addEventListener('click', async () => {
  $('new-modal').hidden = true
  const last = localStorage.getItem(`lastCwd:${ui.provider}`) || api.homeDir
  const cwd = await api.pickFolder(last)
  if (cwd) startNewSession(cwd, true)
})
$('new-cancel').addEventListener('click', () => ($('new-modal').hidden = true))
$('new-modal').addEventListener('click', (ev) => {
  if (ev.target === $('new-modal')) $('new-modal').hidden = true
})

// rename modal
$('rename-save').addEventListener('click', () => void saveRename(false))
$('rename-reset').addEventListener('click', () => void saveRename(true))
$('rename-cancel').addEventListener('click', closeRenameModal)
$('rename-modal').addEventListener('click', (ev) => {
  if (ev.target === $('rename-modal')) closeRenameModal()
})
$('rename-input').addEventListener('keydown', (ev) => {
  if (ev.isComposing || ev.keyCode === 229) return
  if (ev.key === 'Enter') void saveRename(false)
  else if (ev.key === 'Escape') closeRenameModal()
})

// clean modal
$('clean-select-mode').addEventListener('click', () => {
  $('clean-modal').hidden = true
  ui.selectMode = true
  selectedIds.clear()
  renderSidebar()
})
$('clean-close').addEventListener('click', () => ($('clean-modal').hidden = true))
$('clean-modal').addEventListener('click', (ev) => {
  if (ev.target === $('clean-modal')) $('clean-modal').hidden = true
})

window.addEventListener('keydown', (ev) => {
  if (ev.isComposing || ev.keyCode === 229) return
  const mod = api.platform === 'darwin' ? ev.metaKey : ev.ctrlKey
  if (mod && ev.key.toLowerCase() === 'n') {
    ev.preventDefault()
    newSession()
  } else if (mod && (ev.key === '=' || ev.key === '+' || ev.key === '-' || ev.key === '0')) {
    ev.preventDefault()
    if (ev.key === '0') setChatFontSize(DEFAULT_FONT_SIZE)
    else setChatFontSize(ui.chatFontSize + (ev.key === '-' ? -1 : 1))
  } else if (handleDrawerKeydown(ev)) {
    return
  } else if (
    ev.key === 'Tab' &&
    ev.shiftKey &&
    $('new-modal').hidden &&
    $('rename-modal').hidden &&
    $('clean-modal').hidden &&
    $('confirm-modal').hidden &&
    slashMenuEl.hidden
  ) {
    const c = ui.activeKey ? chats.get(ui.activeKey) : undefined
    if (c && !c.pendingPerm) {
      ev.preventDefault()
      cycleChatMode(c)
    }
  } else if (ev.key === 'Escape') {
    if (!slashMenuEl.hidden) hideSlashMenu()
    else if (!$('new-modal').hidden) $('new-modal').hidden = true
    else if (!$('rename-modal').hidden) closeRenameModal()
    else if (!$('clean-modal').hidden) $('clean-modal').hidden = true
    else if (ui.selectMode) exitSelectMode()
  }
})

// sidebar resizer
{
  const resizer = $('resizer')
  const saved = localStorage.getItem('sideW')
  if (saved) document.documentElement.style.setProperty('--side-w', saved)
  resizer.addEventListener('mousedown', (e) => {
    e.preventDefault()
    resizer.classList.add('dragging')
    document.body.classList.add('resizing')
    const move = (m: MouseEvent) => {
      const w = `${Math.min(560, Math.max(240, m.clientX))}px`
      document.documentElement.style.setProperty('--side-w', w)
      localStorage.setItem('sideW', w)
    }
    const up = () => {
      resizer.classList.remove('dragging')
      document.body.classList.remove('resizing')
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  })
}

window.addEventListener('focus', () => {
  if (ui.activeKey) {
    const c = chats.get(ui.activeKey)
    if (c && c.attention) {
      c.attention = false
      renderSidebar()
    }
  }
  void refresh(ui.provider, true)
})
setInterval(() => {
  if (document.hasFocus()) void refresh(ui.provider, true)
}, 15000)
setInterval(renderSidebar, 60000)

renderSidebar()
void (async () => {
  await detectClis(false)
  await refresh(ui.provider)
})()
