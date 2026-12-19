import type { ProviderCapabilities, ProviderId, SessionInfo } from '../../shared/types'
import { esc } from './markdown'
import { renderHeaderAndComposerState, showChat } from './messages'
import {
  $,
  ALL_PROVIDERS,
  ICON_CLOSE,
  ICON_STOP,
  ICON_TRASH,
  NO_FOLDER,
  PINNED_GROUP,
  activeKeyByProvider,
  api,
  basename,
  capabilities,
  chatKeyFor,
  chats,
  cliStatuses,
  collapsed,
  composerInput,
  dateBucket,
  fmtSize,
  isHomeDir,
  isInstalled,
  isScratch,
  listEl,
  loaded,
  projectLabel,
  projectRoot,
  providerName,
  psDotEl,
  psLabelEl,
  psMenuEl,
  psMetaEl,
  psTriggerEl,
  relTime,
  selectedIds,
  sessions,
  setStatus,
  shortPath,
  ui,
  visibleSessions
} from './state'

export async function ensureCapabilities(p: ProviderId, force = false): Promise<ProviderCapabilities> {
  if (!capabilities[p] || force) {
    capabilities[p] = await api.getCapabilities(p)
  }
  return capabilities[p]!
}

export async function detectClis(force = false): Promise<void> {
  try {
    const [res] = await Promise.all([api.checkClis(force), ...ALL_PROVIDERS.map((p) => ensureCapabilities(p, force))])
    Object.assign(cliStatuses, res)
    renderSidebar()
    renderHeaderAndComposerState()
  } catch {
    /* ignore */
  }
}

export async function refresh(p: ProviderId = ui.provider, quiet = false): Promise<void> {
  if (!cliStatuses[p] || !capabilities[p]) await detectClis(false)
  const st = cliStatuses[p]
  if (st && !st.installed) {
    try {
      sessions[p] = await api.listSessions(p)
    } catch {
      sessions[p] = []
    }
    loaded[p] = true
    if (p === ui.provider) {
      renderSidebar()
      setStatus(`${providerName(p)} 尚未安裝`)
    }
    return
  }

  if (!quiet) setStatus('載入中…')
  try {
    const list = await api.listSessions(p)
    sessions[p] = list
    loaded[p] = true
    if (p === ui.provider) renderSidebar()
    setStatus(`${list.length} 個 session · 更新於 ${new Date().toLocaleTimeString('zh-TW')}`)
  } catch (e: any) {
    loaded[p] = true
    if (p === ui.provider) renderSidebar()
    setStatus(`載入失敗：${e?.message ?? e}`, true)
  }
}

export function renderProviderMenu(): void {
  psMenuEl.innerHTML = ALL_PROVIDERS.map((p) => {
    const st = cliStatuses[p]
    const installedFlag = !st || st.installed
    const activeCls = p === ui.provider ? ' active' : ''
    const uninstCls = !installedFlag ? ' uninstalled' : ''
    const statusText = st
      ? st.installed
        ? st.version
          ? st.version.split(/\s+/)[0]
          : '已安裝'
        : '未安裝'
      : ''
    return `<button type="button" class="ps-option${activeCls}${uninstCls}" data-provider="${p}" role="option" aria-selected="${p === ui.provider}">
      <span class="ps-dot" data-provider="${p}"></span>
      <span class="ps-opt-name">${esc(providerName(p))}</span>
      <span class="ps-opt-status">${esc(statusText)}</span>
      <span class="ps-check">${p === ui.provider ? '✓' : ''}</span>
    </button>`
  }).join('')
}

export function closeProviderMenu(): void {
  if (psMenuEl.hidden) return
  psMenuEl.hidden = true
  psTriggerEl.classList.remove('open')
  psTriggerEl.setAttribute('aria-expanded', 'false')
}

export function selectProvider(nextProv: ProviderId): void {
  closeProviderMenu()
  if (nextProv === ui.provider) return
  if (ui.activeKey) {
    const prev = chats.get(ui.activeKey)
    if (prev) prev.draft = composerInput.value
  }
  ui.provider = nextProv
  localStorage.setItem('provider', ui.provider)
  ui.selectMode = false
  selectedIds.clear()
  const restored = activeKeyByProvider[ui.provider]
  void showChat(restored && chats.has(restored) ? restored : null)
  void refresh()
}

export function renderSidebar(): void {
  document.body.classList.toggle('agy', ui.provider === 'agy')
  document.body.classList.toggle('codex', ui.provider === 'codex')
  document.body.classList.toggle('opencode', ui.provider === 'opencode')

  const curSt = cliStatuses[ui.provider]
  psDotEl.dataset.provider = ui.provider
  psLabelEl.textContent = providerName(ui.provider)
  if (curSt && !curSt.installed) {
    psMetaEl.textContent = '未安裝'
    psMetaEl.classList.add('uninstalled')
  } else {
    psMetaEl.textContent = curSt?.version ? curSt.version.split(/\s+/)[0] : ''
    psMetaEl.classList.remove('uninstalled')
  }
  psTriggerEl.title = curSt
    ? curSt.installed
      ? `${providerName(ui.provider)} (${curSt.version || '已安裝'}) — 點擊切換 AI`
      : `${providerName(ui.provider)}（未安裝）— 點擊切換 AI`
    : '點擊切換 AI'
  if (!psMenuEl.hidden) renderProviderMenu()

  const installed = isInstalled(ui.provider)
  const newBtn = $('btn-new') as HTMLButtonElement
  newBtn.disabled = !installed
  newBtn.title = installed ? '開新 session (Ctrl+N)' : `尚未安裝 ${providerName(ui.provider)}`

  const viewSwitch = $('view-switch')
  viewSwitch.querySelectorAll<HTMLButtonElement>('.vs-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === ui.groupMode)
  })

  const notifyBtn = $('btn-notify')
  notifyBtn.classList.toggle('muted', !ui.notifyEnabled)
  notifyBtn.title = ui.notifyEnabled ? '桌面通知：開啟（點一下靜音）' : '桌面通知：已靜音（點一下開啟）'

  const batchBar = $('batch-bar')
  batchBar.hidden = !ui.selectMode
  if (ui.selectMode) {
    $('batch-count').textContent = `已選 ${selectedIds.size} 個`
    ;($('btn-batch-delete') as HTMLButtonElement).disabled = selectedIds.size === 0
  }

  let html = ''

  if (cliStatuses[ui.provider] && !installed) {
    const hint = cliStatuses[ui.provider]!.installHint
    html += `<div class="not-installed-card">
      <div class="ni-title">尚未安裝 ${esc(providerName(ui.provider))}</div>
      <div class="ni-desc">此電腦目前未偵測到 <b>${esc(ui.provider)}</b> 指令。安裝完成後按右上角「⟳」即可開始使用：</div>
      <code>${esc(hint)}</code>
      <div class="ni-actions">
        <button class="btn sm" data-ni="copy">複製指令</button>
        <button class="btn sm" data-ni="recheck">重新檢測</button>
      </div>
    </div>`
  }

  const pendingChats = [...chats.values()].filter((c) => c.provider === ui.provider && !c.sessionId)
  if (pendingChats.length) {
    html += `<div class="group"><div class="group-h"><span class="caret">▾</span>新 session</div>`
    for (const c of pendingChats) {
      html += `<div class="item pending ${c.running ? 'running' : ''} ${c.attention ? 'attention' : ''} ${
        ui.activeKey === c.key ? 'active' : ''
      }" data-key="${esc(c.key)}" data-pending="1">
        <span class="dot"></span>
        <div class="body"><div class="title">${esc(c.title)}</div><div class="meta">${esc(
          c.cwd ? shortPath(c.cwd) : ''
        )}</div></div>
        <div class="actions"><button class="stop" data-action="discard" title="關閉新對話">${ICON_CLOSE}</button></div></div>`
    }
    html += `</div>`
  }

  const items = visibleSessions()
  const pinnedItems = items.filter((s) => s.pinned)
  const restItems = items.filter((s) => !s.pinned)
  const useTimeGroups = ui.groupMode === 'time'

  const groups = new Map<string, { label: string; title: string; items: SessionInfo[] }>()
  if (pinnedItems.length) {
    groups.set(PINNED_GROUP, { label: '📌 已釘選', title: '', items: pinnedItems })
  }
  for (const s of restItems) {
    let gk: string, label: string, title: string
    if (!useTimeGroups) {
      if (!s.cwd || isScratch(s.cwd)) {
        gk = NO_FOLDER
        label = '無資料夾 / 暫存'
        title = '未指定資料夾、暫存工作區或未記錄目錄的對話'
      } else {
        const root = projectRoot(s.cwd)
        gk = api.platform === 'win32' ? root.toLowerCase() : root
        label = isHomeDir(root) ? '~ (家目錄)' : basename(root)
        title = root
      }
    } else {
      gk = label = dateBucket(s.updatedAt)
      title = ''
    }
    if (!groups.has(gk)) groups.set(gk, { label, title, items: [] })
    groups.get(gk)!.items.push(s)
  }
  const noFolder = groups.get(NO_FOLDER)
  if (noFolder) {
    groups.delete(NO_FOLDER)
    groups.set(NO_FOLDER, noFolder)
  }

  for (const [gk, g] of groups) {
    const gid = `${ui.provider}:${useTimeGroups ? 't' : 'p'}:${gk}`
    html += `<div class="group ${collapsed.has(gid) ? 'collapsed' : ''}" data-gid="${esc(gid)}">
      <div class="group-h" title="${esc(g.title)}"><span class="caret">▾</span>${esc(g.label)}<span class="count">${
        g.items.length
      }</span></div>`
    for (const s of g.items) {
      const key = chatKeyFor(s)
      const c = chats.get(key)
      const parts: string[] = []
      if ((useTimeGroups || s.pinned) && s.cwd) parts.push(projectLabel(s.cwd))
      parts.push(relTime(s.updatedAt))
      if (s.sizeBytes !== undefined) parts.push(fmtSize(s.sizeBytes))
      const meta = parts.join(' · ')
      const checked = selectedIds.has(s.id)
      const lead = ui.selectMode
        ? `<input class="chk" type="checkbox" ${checked ? 'checked' : ''} />`
        : `<span class="dot"></span>`
      const stopBtn =
        !ui.selectMode && c?.running
          ? `<button class="stop" data-action="stop" title="停止生成">${ICON_STOP}</button>`
          : ''
      const trail = ui.selectMode
        ? ''
        : `<div class="actions">${stopBtn}<button class="del" data-action="delete" title="刪除">${ICON_TRASH}</button></div>`
      html += `<div class="item ${c?.running ? 'running' : ''} ${c?.attention ? 'attention' : ''} ${
        ui.activeKey === key ? 'active' : ''
      }" data-key="${esc(key)}" data-id="${esc(s.id)}" title="${esc(s.title)}\n${esc(s.cwd ?? '')}\n${esc(s.id)}">
        ${lead}
        <div class="body"><div class="title">${esc(s.title)}</div><div class="meta">${esc(meta)}</div></div>
        ${trail}</div>`
    }
    html += `</div>`
  }

  if (!html) {
    html = `<div class="group-h" style="cursor:default">${
      loaded[ui.provider] ? (ui.filter ? '沒有符合的 session' : '目前沒有 session') : '載入中…'
    }</div>`
  }
  listEl.innerHTML = html
  renderHeaderAndComposerState()
}
