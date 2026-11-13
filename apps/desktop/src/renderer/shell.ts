import type { ShellTheme, ShellThemeApi, ShellWindowApi } from '@/shared/shell'

export const shellWindow = (window as Window & { simShell?: ShellWindowApi }).simShell

/** Uses Sim's resolved theme, falling back to the system before an app theme is known. */
export async function initializeShellPage() {
  const api = (window as Window & { simShellTheme?: ShellThemeApi }).simShellTheme
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  let theme: ShellTheme | undefined
  let receivedUpdate = false
  const syncTheme = () => {
    const dark = theme ? theme === 'dark' : system.matches
    const root = document.documentElement
    root.classList.toggle('dark', dark)
    root.classList.toggle('light', !dark)
    root.dataset.theme = dark ? 'dark' : 'light'
    root.style.colorScheme = dark ? 'dark' : 'light'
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

interface ShellSurfaceHost {
  resize: (height: number) => void
  dismiss: () => void
  /** The control focus starts on; the surface itself when absent. */
  initialFocus: (surface: HTMLElement) => HTMLElement | null | undefined
}

/**
 * Native host lifecycle for a bundled window: sets the starting focus, keeps the window at the
 * content's full height, counting what a clamped `data-shell-scroll` region hides, and dismisses
 * on Escape even when a disabled control has left focus on the document.
 */
export function mountShellSurface(
  element: HTMLElement | null,
  { resize, dismiss, initialFocus }: ShellSurfaceHost
) {
  if (!element) return
  const owner = element.ownerDocument
  const initial = initialFocus(element)
  initial?.focus()
  if (owner.activeElement !== initial) element.focus()
  const scroll = element.querySelector<HTMLElement>('[data-shell-scroll]')
  const fitWindow = () => {
    const hidden = scroll ? scroll.scrollHeight - scroll.clientHeight : 0
    resize(Math.ceil(element.getBoundingClientRect().height + hidden))
  }
  const sizes = new ResizeObserver(fitWindow)
  sizes.observe(element)
  for (const child of scroll?.children ?? []) sizes.observe(child)
  const mutations = new MutationObserver(fitWindow)
  mutations.observe(element, { childList: true, characterData: true, subtree: true })
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    dismiss()
  }
  owner.addEventListener('keydown', onKeyDown)
  fitWindow()
  return () => {
    sizes.disconnect()
    mutations.disconnect()
    owner.removeEventListener('keydown', onKeyDown)
  }
}
