import { focusChipModalContent } from '@sim/emcn'
import {
  CARD_SHADOW_ROOM,
  type CardWindowApi,
  type ShellTheme,
  type ShellThemeApi,
  type ShellWindowApi,
} from '@/shared/shell'

export const shellWindow = (window as Window & { simShell?: ShellWindowApi }).simShell

const cardWindow = (window as Window & { simCardWindow?: CardWindowApi }).simCardWindow

/** Whether the page's card draws its own shadow, in a transparent window with room for it. */
export const cardDrawsShadow = cardWindow?.drawsShadow ?? false

/** How much bigger the window is than the card it holds. */
export const cardRoom = cardDrawsShadow
  ? { width: 2 * CARD_SHADOW_ROOM.side, height: CARD_SHADOW_ROOM.top + CARD_SHADOW_ROOM.bottom }
  : { width: 0, height: 0 }

/**
 * Lays the card out in its window, with room for its shadow, and has clicks caught only on it.
 * Does nothing where the window keeps its native frame.
 */
export function mountCard(card: HTMLElement): (() => void) | undefined {
  if (!cardDrawsShadow || !cardWindow) return
  const { side, top, bottom } = CARD_SHADOW_ROOM
  const { documentElement, body } = card.ownerDocument
  documentElement.style.background = 'transparent'
  body.style.background = 'transparent'
  body.style.padding = `${top}px ${side}px ${bottom}px`
  const over = () => cardWindow.pointerOverCard(true)
  const out = () => cardWindow.pointerOverCard(false)
  card.addEventListener('pointerenter', over)
  card.addEventListener('pointerleave', out)
  return () => {
    card.removeEventListener('pointerenter', over)
    card.removeEventListener('pointerleave', out)
  }
}

/** Uses Sim's resolved theme, falling back to the system before an app theme is known. */
export async function initializeShellPage() {
  const api = (window as Window & { simShellTheme?: ShellThemeApi }).simShellTheme
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  let theme: ShellTheme | undefined
  let receivedUpdate = false
  const syncTheme = () => {
    const dark = theme ? theme === 'dark' : system.matches
    document.documentElement.classList.toggle('dark', dark)
    document.documentElement.classList.toggle('light', !dark)
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  }
  api?.onChange((next) => {
    receivedUpdate = true
    theme = next
    syncTheme()
  })
  syncTheme()
  const initialTheme = await api?.get()
  if (!receivedUpdate) theme = initialTheme
  syncTheme()
  system.addEventListener('change', syncTheme)
}

/** Fits the native window to the complete modal, including changing inline messages. */
function observeShellSize(element: HTMLDivElement | null) {
  if (!element || !shellWindow) return
  const resize = () => {
    const body = element.querySelector<HTMLElement>('[data-chip-modal-body]')
    const overflow = body ? body.scrollHeight - body.clientHeight : 0
    const height = element.getBoundingClientRect().height + overflow + cardRoom.height
    shellWindow.resizeContent(Math.ceil(height))
  }
  const observer = new ResizeObserver(resize)
  observer.observe(element)
  for (const child of element.querySelectorAll('[data-chip-modal-body] > *'))
    observer.observe(child)
  const mutations = new MutationObserver(resize)
  mutations.observe(element, { childList: true, characterData: true, subtree: true })
  resize()
  return () => {
    observer.disconnect()
    mutations.disconnect()
  }
}

/** Native host lifecycle; Escape also works when a disabled control leaves focus on the document. */
export function mountShellModal(element: HTMLDivElement | null, dismiss: () => void) {
  if (!element) return
  focusChipModalContent(element)
  const stopCard = mountCard(element)
  const stopSizing = observeShellSize(element)
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      dismiss()
    }
  }
  element.ownerDocument.addEventListener('keydown', onKeyDown)
  return () => {
    stopSizing?.()
    stopCard?.()
    element.ownerDocument.removeEventListener('keydown', onKeyDown)
  }
}
