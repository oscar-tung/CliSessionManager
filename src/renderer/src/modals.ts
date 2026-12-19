import type { SessionInfo } from '../../shared/types'
import { esc } from './markdown'
import { refresh, renderSidebar } from './sidebar'
import { stopChat } from './slash'
import {
  $,
  activeKeyByProvider,
  alias,
  api,
  chatKeyFor,
  chats,
  fmtSize,
  selectedIds,
  sessions,
  setStatus,
  ui
} from './state'

export async function togglePin(s: SessionInfo): Promise<void> {
  const next = !s.pinned
  s.pinned = next
  await api.updateMeta(s.provider, s.id, { pinned: next })
  renderSidebar()
}

export function openRenameModal(s: SessionInfo): void {
  ui.renameTarget = s
  const input = $('rename-input') as HTMLInputElement
  input.value = s.title
  $('rename-modal').hidden = false
  requestAnimationFrame(() => {
    input.focus()
    input.select()
  })
}

export function closeRenameModal(): void {
  ui.renameTarget = null
  $('rename-modal').hidden = true
}

export async function saveRename(reset = false): Promise<void> {
  if (!ui.renameTarget) return
  const s = ui.renameTarget
  const input = $('rename-input') as HTMLInputElement
  const next = reset ? '' : input.value.trim()
  await api.updateMeta(s.provider, s.id, { title: next })
  if (next) {
    if (!s.originalTitle) s.originalTitle = s.title
    s.title = next
  } else if (s.originalTitle) {
    s.title = s.originalTitle
  }
  const c = chats.get(chatKeyFor(s))
  if (c) c.title = s.title
  closeRenameModal()
  renderSidebar()
  if (reset) void refresh(s.provider, true)
}

export function exitSelectMode(): void {
  ui.selectMode = false
  selectedIds.clear()
  renderSidebar()
}

export function openCleanModal(): void {
  const list = sessions[ui.provider].filter((s) => !s.pinned)
  const now = Date.now()
  const day = 86400 * 1000

  const presets: { label: string; items: SessionInfo[] }[] = [
    { label: '清理 7 天前的 session', items: list.filter((s) => s.updatedAt < now - 7 * day) },
    { label: '清理 30 天前的 session', items: list.filter((s) => s.updatedAt < now - 30 * day) }
  ]

  const container = $('clean-options')
  container.innerHTML = ''
  for (const p of presets) {
    const bytes = p.items.reduce((acc, s) => acc + (s.sizeBytes ?? 0), 0)
    const btn = document.createElement('button')
    btn.className = 'clean-opt'
    btn.disabled = p.items.length === 0
    btn.innerHTML = `<span>${esc(p.label)}</span><span class="badge">${p.items.length} 個${
      bytes > 0 ? ' · ' + fmtSize(bytes) : ''
    }</span>`
    btn.addEventListener('click', async () => {
      $('clean-modal').hidden = true
      await batchDeleteSessions(p.items, p.label)
    })
    container.appendChild(btn)
  }
  $('clean-modal').hidden = false
}

export function openConfirmModal(opts: {
  title: string
  itemTitle?: string
  itemSub?: string
  warn?: string
  okLabel?: string
}): Promise<boolean> {
  const modal = $('confirm-modal')
  const titleEl = $('confirm-title')
  const warnEl = $('confirm-warn')
  const cardEl = $('confirm-card')
  const itemTitleEl = $('confirm-item-title')
  const itemSubEl = $('confirm-item-sub')
  const cancelBtn = $('confirm-cancel') as HTMLButtonElement
  const okBtn = $('confirm-ok') as HTMLButtonElement

  titleEl.textContent = opts.title
  warnEl.textContent = opts.warn ?? '此動作無法復原，刪除後將永久移除紀錄。'
  okBtn.textContent = opts.okLabel ?? '確認刪除'

  if (opts.itemTitle || opts.itemSub) {
    cardEl.hidden = false
    itemTitleEl.textContent = opts.itemTitle ?? ''
    itemTitleEl.hidden = !opts.itemTitle
    itemSubEl.textContent = opts.itemSub ?? ''
    itemSubEl.hidden = !opts.itemSub
  } else {
    cardEl.hidden = true
  }

  modal.hidden = false
  requestAnimationFrame(() => cancelBtn.focus())

  return new Promise<boolean>((resolve) => {
    const cleanup = (result: boolean) => {
      modal.hidden = true
      okBtn.removeEventListener('click', onOk)
      cancelBtn.removeEventListener('click', onCancel)
      modal.removeEventListener('click', onBackdrop)
      document.removeEventListener('keydown', onKey, true)
      resolve(result)
    }
    const onOk = () => cleanup(true)
    const onCancel = () => cleanup(false)
    const onBackdrop = (ev: MouseEvent) => {
      if (ev.target === modal) cleanup(false)
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        cleanup(false)
      }
    }
    okBtn.addEventListener('click', onOk)
    cancelBtn.addEventListener('click', onCancel)
    modal.addEventListener('click', onBackdrop)
    document.addEventListener('keydown', onKey, true)
  })
}

export async function deleteSession(s: SessionInfo): Promise<void> {
  const ok = await openConfirmModal({
    title: '確定要刪除這個 session？',
    itemTitle: s.title,
    itemSub: s.id,
    okLabel: '刪除'
  })
  if (!ok) return
  const key = chatKeyFor(s)
  await stopChat(key)
  chats.delete(key)
  alias.delete(s.id)
  if (ui.activeKey === key) ui.activeKey = null
  if (activeKeyByProvider[s.provider] === key) activeKeyByProvider[s.provider] = null
  setStatus('刪除中…')
  try {
    await api.deleteSession(s.provider, s.id)
    sessions[s.provider] = sessions[s.provider].filter((x) => x.id !== s.id)
    renderSidebar()
    setStatus('已刪除')
  } catch (e: any) {
    setStatus(`刪除失敗：${e?.message ?? e}`, true)
  }
  void refresh(s.provider, true)
}

export async function batchDeleteSessions(targets: SessionInfo[], label: string): Promise<void> {
  if (targets.length === 0) return
  const bytes = targets.reduce((acc, s) => acc + (s.sizeBytes ?? 0), 0)
  const ok = await openConfirmModal({
    title: `確定要刪除這 ${targets.length} 個 session？`,
    itemTitle: label,
    itemSub: bytes > 0 ? `共 ${targets.length} 個項目 · 約 ${fmtSize(bytes)}` : `共 ${targets.length} 個項目`,
    okLabel: `刪除 ${targets.length} 個`
  })
  if (!ok) return
  const p = targets[0].provider
  for (const s of targets) {
    const key = chatKeyFor(s)
    await stopChat(key)
    chats.delete(key)
    alias.delete(s.id)
    if (ui.activeKey === key) ui.activeKey = null
    if (activeKeyByProvider[p] === key) activeKeyByProvider[p] = null
  }
  setStatus(`正在刪除 ${targets.length} 個 session…`)
  const ids = targets.map((s) => s.id)
  const { deleted, failed } = await api.deleteSessions(p, ids)
  const idSet = new Set(ids)
  sessions[p] = sessions[p].filter((s) => !idSet.has(s.id))
  exitSelectMode()
  setStatus(failed > 0 ? `已刪除 ${deleted} 個，失敗 ${failed} 個` : `已刪除 ${deleted} 個 session`, failed > 0)
  void refresh(p, true)
}
