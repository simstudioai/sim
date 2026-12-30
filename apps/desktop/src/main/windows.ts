import { createLogger } from '@sim/logger'
import type { BrowserWindow, BrowserWindowConstructorOptions, WebContents } from 'electron'
import { openAppLinkWithConsent } from '@/main/app-links'
import {
  classifyBlankChildNavigation,
  classifyWindowOpen,
  openExternalSafe,
} from '@/main/navigation'
import { scrubUrl } from '@/main/observability'
import { handleWillPreventUnload } from '@/main/window'

const logger = createLogger('DesktopWindows')

const popupContents = new WeakSet<WebContents>()

/**
 * Child windows share the opener's session for OAuth state and window.opener
 * messaging. These preferences isolate ordinary OAuth children from Sim's
 * privileged preload.
 */
const ISOLATED_CHILD_WINDOW_OPTIONS = {
  webPreferences: {
    preload: undefined,
    additionalArguments: [],
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    webviewTag: false,
  },
} satisfies BrowserWindowConstructorOptions

/** Popups keep the native Windows frame but not the app's menu bar, which Alt still reveals. */
function childWindowOptions(platform: NodeJS.Platform): BrowserWindowConstructorOptions {
  return platform === 'win32'
    ? { ...ISOLATED_CHILD_WINDOW_OPTIONS, autoHideMenuBar: true }
    : ISOLATED_CHILD_WINDOW_OPTIONS
}

/**
 * Marks a WebContents as a guarded popup child (MCP OAuth, blank-then-assign)
 * so the navigation classifier can apply the more permissive popup policy.
 */
function registerPopupContents(contents: WebContents): void {
  popupContents.add(contents)
}

export function isPopupContents(contents: WebContents): boolean {
  return popupContents.has(contents)
}

export interface WindowPolicyDeps {
  appOrigin: () => string
  openAppWindow: (url: string) => void
  allowHttpLocalhost: boolean
  isExitCommitted: () => boolean
  /** Injectable for platform-specific window behavior tests. */
  platform?: NodeJS.Platform
}

/**
 * Applies the window.open routing policy to a WebContents. Internal pages
 * open as full, independently navigable Sim windows; API URLs download; MCP OAuth popups and
 * blank-then-assign children are allowed in the same partition so
 * window.opener/postMessage keep working; everything else goes to the system
 * browser. Plain http (loopback included) and links to other apps are honoured
 * only from Sim's own windows, never from a popup's third-party page.
 */
export function attachWindowOpenPolicy(contents: WebContents, deps: WindowPolicyDeps): void {
  contents.setWindowOpenHandler((details) => {
    const isPopup = isPopupContents(contents)
    const action = classifyWindowOpen(details.url, details.frameName, deps.appOrigin(), isPopup)
    switch (action) {
      case 'popup-mcp':
      case 'popup-blank':
        return {
          action: 'allow',
          overrideBrowserWindowOptions: childWindowOptions(deps.platform ?? process.platform),
        }
      case 'popup-internal': {
        deps.openAppWindow(details.url)
        return { action: 'deny' }
      }
      case 'download':
        contents.downloadURL(details.url)
        return { action: 'deny' }
      case 'external':
        void openExternalSafe(details.url, deps.allowHttpLocalhost && !isPopup, {
          allowHttp: !isPopup,
        })
        return { action: 'deny' }
      case 'app-link':
        void openAppLinkWithConsent(details.url, contents)
        return { action: 'deny' }
      default:
        logger.warn('Denied window.open', { url: scrubUrl(details.url) })
        return { action: 'deny' }
    }
  })

  contents.on('did-create-window', (child, details) => {
    registerPopupContents(child.webContents)
    attachWindowOpenPolicy(child.webContents, deps)
    child.webContents.on('will-prevent-unload', (event) => {
      handleWillPreventUnload(child, event, deps.isExitCommitted())
    })
    const kind = classifyWindowOpen(details.url, details.frameName, deps.appOrigin())
    if (kind === 'popup-blank') {
      attachBlankChildGuards(child, deps, details.frameName, contents)
    }
  })
}

/**
 * Routes the first real navigation of an about:blank child. Electron creates
 * that transient document with inherited preferences, so it is treated only
 * as a handoff: the first real URL opens elsewhere and the child closes. The
 * one exception is the MCP OAuth popup, whose first URL is the provider's
 * authorization page: it stays in this isolated child, as a direct
 * `popup-mcp` open would, and the popup navigation policy takes over.
 */
function attachBlankChildGuards(
  child: BrowserWindow,
  deps: WindowPolicyDeps,
  frameName: string,
  opener: WebContents
): void {
  const onWillNavigate = (event: Electron.Event, url: string) => {
    const action = classifyBlankChildNavigation(url, deps.appOrigin(), frameName)
    if (action === 'ignore') {
      return
    }
    if (action === 'popup') {
      child.webContents.off('will-navigate', onWillNavigate)
      return
    }
    event.preventDefault()
    if (action === 'internal') {
      deps.openAppWindow(url)
    } else if (action === 'download') {
      opener.downloadURL(url)
    } else if (action === 'external') {
      const openedFromPopup = isPopupContents(opener)
      void openExternalSafe(url, deps.allowHttpLocalhost && !openedFromPopup, {
        allowHttp: !openedFromPopup,
      })
    }
    if (!child.isDestroyed()) {
      child.close()
    }
  }
  child.webContents.on('will-navigate', onWillNavigate)
}
