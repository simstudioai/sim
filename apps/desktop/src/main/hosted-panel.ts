import type { Event, Rectangle } from 'electron'
import { BrowserWindow, nativeTheme } from 'electron'
import { attachContextMenu, type ContextMenuDeps } from '@/main/context-menu'
import { classifyLoadError } from '@/main/load-health'
import { backgroundColorFor } from '@/main/shell-theme'
import { handleWillPreventUnload } from '@/main/window'
import { createSecureWebPreferences } from '@/main/window-preferences'
import { attachWindowOpenPolicy, type WindowPolicyDeps } from '@/main/windows'

/** What any panel needs to host a page of Sim's. */
export interface HostedPanelHost {
  partition: () => string
  themeBackground: () => 'dark' | 'light' | undefined
  isPackaged: boolean
  windowPolicy: WindowPolicyDeps
  contextMenu: ContextMenuDeps
}

interface HostedPanelOptions {
  bounds: Rectangle
  minWidth: number
  minHeight: number
  /** Null gives a plain page, with no bridge at all. */
  preloadPath: string | null
  onReady: (panel: BrowserWindow) => void
  onClosed: () => void
  onLoadFailed: () => void
  /**
   * Decides about leaving a page that holds unsent edits, which `event.preventDefault()` lets go.
   * Without it, the person is asked.
   */
  onUnsavedLeave?: (panel: BrowserWindow, event: Event) => void
}

/** A panel that floats above every other app and hosts a page of Sim's, once it is told which. */
export function createHostedPanel(
  host: HostedPanelHost,
  options: HostedPanelOptions
): BrowserWindow {
  const panel = new BrowserWindow({
    title: 'Sim',
    ...options.bounds,
    minWidth: options.minWidth,
    minHeight: options.minHeight,
    // A macOS panel floats over full-screen apps and on every Space, and takes keyboard focus
    // without activating Sim, so summoning it never pulls the main window forward.
    ...(process.platform === 'darwin' ? { type: 'panel' } : { skipTaskbar: true }),
    alwaysOnTop: true,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    show: false,
    backgroundColor: backgroundColorFor(host.themeBackground(), nativeTheme.shouldUseDarkColors),
    webPreferences: createSecureWebPreferences(
      host.partition(),
      options.preloadPath,
      host.isPackaged
    ),
  })
  panel.once('ready-to-show', () => options.onReady(panel))
  panel.on('closed', options.onClosed)
  panel.webContents.on('did-fail-load', (_event, errorCode, _description, url, isMainFrame) => {
    if (isMainFrame && classifyLoadError(errorCode, url) !== 'ignored') options.onLoadFailed()
  })
  // A crashed page cannot recover in place; the next use builds a fresh window instead.
  panel.webContents.on('render-process-gone', () => panel.destroy())
  panel.webContents.on('will-prevent-unload', (event) => {
    if (options.onUnsavedLeave) options.onUnsavedLeave(panel, event)
    else handleWillPreventUnload(panel, event, host.windowPolicy.isExitCommitted())
  })
  attachWindowOpenPolicy(panel.webContents, host.windowPolicy)
  attachContextMenu(panel.webContents, host.contextMenu)
  return panel
}
