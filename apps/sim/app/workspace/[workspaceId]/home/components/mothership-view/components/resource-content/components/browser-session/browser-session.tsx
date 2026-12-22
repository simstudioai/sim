'use client'

import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type {
  BrowserMediaPermissionRequest,
  BrowserOmniboxFocusMode,
  BrowserPagePromptResponse,
  BrowserPanelAnchor,
  BrowserPanelBounds,
  BrowserSitePermissionRequest,
} from '@sim/browser-protocol'
import { googleSearchUrl, isBrowserTheme } from '@sim/browser-protocol'
import type { BrowserAddToChatPayload, DesktopAppearanceTheme } from '@sim/desktop-bridge'
import {
  Button,
  ChipConfirmModal,
  ChipInput,
  chipVariants,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  MoreHorizontal,
  OverflowText,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverItem,
} from '@sim/emcn'
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  MessageSquareText,
  RefreshCw,
  Search,
  X,
} from '@sim/emcn/icons'
import { useTheme } from 'next-themes'
import { createPortal } from 'react-dom'
import { BrowserImportDialog } from '@/components/browser-import/browser-import-dialog'
import { EmptyState } from '@/components/empty-state/empty-state'
import { Favicon } from '@/components/favicon'
import {
  onBrowserOmniboxFocusRequest,
  takeBrowserOmniboxFocusRequest,
} from '@/lib/browser-agent/omnibox-focus'
import { onFocusVisibleBrowserOmnibox } from '@/lib/browser-agent/renderer-shortcuts'
import {
  loadBrowserSearchSuggestions,
  loadBrowserSuggestionSources,
  onBrowserAddPageToChat,
  onBrowserAddToChat,
  onBrowserAppearanceThemeChanged,
  onBrowserFillAvailability,
  onBrowserFindClose,
  onBrowserFindOpen,
  onBrowserOmniboxFocus,
  onBrowserPanelDisplaced,
  onBrowserToolbarCommand,
  reportBrowserPanelBounds,
  reportBrowserPanelFocused,
  reportBrowserTheme,
  sendBrowserPanelAction,
  setBrowserPanelOccluded,
  showBrowserCredentialChooser,
  showBrowserToolbarMenu,
  supportsAtomicBrowserPanelOcclusion,
  supportsBrowserPanelAction,
} from '@/lib/browser-agent/transport'
import { formatShortcut, hasPrimaryModifier } from '@/lib/core/utils/platform'
import { getDesktopBridge } from '@/lib/desktop'
import {
  loadDesktopBrowserAppearanceTheme,
  resolveDesktopAppearanceTheme,
} from '@/lib/desktop/appearance'
import { trackPanelFocus } from '@/lib/desktop/panel-focus'
import { truncateSelectionTitle } from '@/lib/mothership/chat/selection-context'
import { addMothershipContext } from '@/lib/mothership/events'
import {
  BrowserContinueSignInMenuItems,
  BrowserContinueSignInNotice,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-continue-sign-in'
import { BrowserDownloads } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-downloads'
import { BrowserFindBar } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-find-bar'
import { BrowserLoadingBar } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-loading-bar'
import { BrowserPageDialogModal } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-page-dialog'
import { BrowserPageIssueView } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-page-issue'
import {
  BrowserAppLaunchNoticeBar,
  BrowserPagePromptModal,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-page-prompt'
import {
  type BrowserPanelFrame,
  type BrowserPanelOverlay,
  type BrowserPanelOverlayController,
  type BrowserPanelSnapshotLayer,
  createBrowserPanelGeometryOcclusionLease,
  hasNativeSurfaceOcclusion,
  mutationsTouchNativeSurfaceOcclusion,
  useBrowserPanelOcclusion,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-panel-occlusion'
import { BrowserThemeNotice } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-theme-notice'
import {
  buildOmniboxSuggestions,
  hostFirstUrl,
  initialOmniboxHighlight,
  isSearchQueryInput,
  mergeSuggestionSources,
  moveActiveIndex,
  type OmniboxSuggestion,
  omniboxSuggestionKey,
  type UrlSuggestion,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/url-suggestions'
import { useContinueSignIn } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/use-continue-sign-in'
import { ResourceZoomMenuItems } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/resource-zoom-menu-items'
import { useDebounce } from '@/hooks/use-debounce'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'
import { useBrowserSessionStore } from '@/stores/browser-session/store'
import { MOTHERSHIP_WIDTH } from '@/stores/constants'
import type { ChatContext } from '@/stores/panel'

/** Ties the omnibox to its listbox for assistive tech. */
const SUGGESTIONS_LIST_ID = 'browser-url-suggestions'
const SEARCH_SUGGESTIONS_DEBOUNCE_MS = 160
const OMNIBOX_DRAG_THRESHOLD_PX = 4

const suggestionRowId = (index: number) => `${SUGGESTIONS_LIST_ID}-${index}`

interface AddressSearchIconProps {
  className?: string
}

/** The address's search icon, dropped in a narrow toolbar so the address keeps its width. */
function AddressSearchIcon({ className }: AddressSearchIconProps) {
  return <Search className={cn(className, '@max-sm/browser-toolbar:hidden')} />
}

/** A browser-imported icon stays local; otherwise the site's favicon. */
function BrowserSuggestionIcon({ suggestion }: { suggestion: UrlSuggestion }) {
  const [failedIcon, setFailedIcon] = useState<string | null>(null)
  const fallback = <Globe className='size-4 shrink-0 text-[var(--text-icon)]' />
  if (suggestion.icon) {
    if (failedIcon === suggestion.icon) return fallback
    const icon = suggestion.icon
    return (
      <img
        src={icon}
        alt=''
        className='size-4 shrink-0 rounded-[3px]'
        onError={() => setFailedIcon(icon)}
      />
    )
  }
  return (
    <Favicon
      host={suggestion.hostname}
      className='size-4 shrink-0 rounded-[3px]'
      fallback={fallback}
    />
  )
}

/**
 * Converts a native page selection into the browser-tab mention shown in chat. A blank selection
 * has nothing to quote, so it becomes nothing.
 */
export function browserSelectionContext({
  text,
  tabId,
  url,
  title,
}: BrowserAddToChatPayload): Extract<ChatContext, { kind: 'browser_tab' }> | null {
  if (!text.trim()) return null
  return {
    kind: 'browser_tab',
    tabId,
    label: 'Browser',
    selection: {
      text,
      ...(url ? { url } : {}),
      // Installed shells send the title uncapped; the chat's contract allows 512 characters.
      ...(title ? { title: truncateSelectionTitle(title) } : {}),
    },
  }
}

/**
 * The browser panel. The real agent-browser page is a native view the
 * desktop app overlays EXACTLY on this component's body area — so the page
 * here is fully interactive (real clicks, typing, scrolling), not a video
 * stream. This component's jobs are geometry (continuously reporting the
 * body rect for the overlay to track) and browser chrome (URL bar,
 * back/forward, reload) driven by page-state pushes.
 */
/**
 * Omnibox-style resolution for the URL bar: explicit schemes pass through,
 * host-looking input becomes a URL (http:// for localhost/IPs since local dev
 * servers rarely speak TLS, https:// otherwise), and everything else runs as
 * a Google search — like any browser's address bar.
 */
function resolveUrlBarInput(raw: string): string {
  const input = raw.trim()
  if (/^https?:\/\//i.test(input)) return input
  if (isSearchQueryInput(input)) return googleSearchUrl(input)
  const isLocal =
    /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|0\.0\.0\.0|\[::1?\])(:\d+)?([/?#]|$)/i.test(input)
  return `${isLocal ? 'http' : 'https'}://${input}`
}

/** Selects after keyboard or programmatic focus has settled. */
function selectFocusedOmniboxOnNextFrame(input: HTMLInputElement): number {
  return requestAnimationFrame(() => {
    if (input.ownerDocument.activeElement === input) {
      input.select()
    }
  })
}

/** Chromium cancels focus-click select-all once the pointer becomes a drag. */
function exceededOmniboxDragThreshold(
  originX: number,
  originY: number,
  clientX: number,
  clientY: number
): boolean {
  return Math.hypot(clientX - originX, clientY - originY) > OMNIBOX_DRAG_THRESHOLD_PX
}

/** Removes the selection left behind when focus moves into the native page view. */
function clearOmniboxSelection(input: HTMLInputElement): void {
  const caret = input.selectionEnd ?? input.value.length
  input.setSelectionRange(caret, caret)
}

/** Covers both prompt types across every globally admitted native tab without unbounded retention. */
const MAX_HANDLED_PERMISSION_REQUESTS = 256

/** Claims the one renderer response allowed for a native browser permission request. */
export function claimPermissionResponse(
  handledRequestIds: Set<string>,
  requestId: string
): boolean {
  if (handledRequestIds.has(requestId)) return false
  handledRequestIds.add(requestId)
  while (handledRequestIds.size > MAX_HANDLED_PERMISSION_REQUESTS) {
    const oldest = handledRequestIds.values().next().value
    if (typeof oldest !== 'string') break
    handledRequestIds.delete(oldest)
  }
  return true
}

type BrowserPermissionRequest = BrowserMediaPermissionRequest | BrowserSitePermissionRequest

export function browserPermissionResponseAction(
  request: BrowserPermissionRequest
): 'respond-media-permission' | 'respond-site-permission' {
  return 'tabId' in request ? 'respond-site-permission' : 'respond-media-permission'
}

function shouldShowBrowserPermissionRequest(
  requestId: string | undefined,
  answeredRequestId: string | null,
  visible: boolean
): boolean {
  return visible && requestId !== undefined && requestId !== answeredRequestId
}

function browserPermissionPrompt(request: BrowserPermissionRequest): {
  title: string
  text: string
} {
  if ('tabId' in request) {
    return {
      title: 'Open another website?',
      text: `This page wants to open ${request.origin}. If you allow it, it stays allowed for the rest of this browser task. Only allow websites you trust.`,
    }
  }

  const devices = request.devices.join(' and ')
  return {
    title: `Allow ${request.origin} to use your ${devices}?`,
    text: `Allowing gives this page access to your ${devices} until it navigates. Block if you did not expect this request.`,
  }
}

interface BrowserPermissionModalProps {
  request: BrowserPermissionRequest | undefined
  open: boolean
  onDecision: (
    requestId: string,
    action: ReturnType<typeof browserPermissionResponseAction>,
    allowed: boolean
  ) => void
}

export function BrowserPermissionModal({ request, open, onDecision }: BrowserPermissionModalProps) {
  const requestId = request?.requestId
  const responseAction = request ? browserPermissionResponseAction(request) : undefined
  useEffect(() => {
    if (!requestId || !responseAction) return
    return () => onDecision(requestId, responseAction, false)
  }, [onDecision, requestId, responseAction])

  if (!request) return null
  const prompt = browserPermissionPrompt(request)
  const activeResponseAction = browserPermissionResponseAction(request)

  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onDecision(request.requestId, activeResponseAction, false)
      }}
      title={prompt.title}
      text={prompt.text}
      defaultAction='dismiss'
      dismissLabel='Block'
      confirm={{
        label: 'Allow',
        onClick: () => onDecision(request.requestId, activeResponseAction, true),
        variant: 'primary',
      }}
    />
  )
}

/** Places the replacement on the native view's exact, unclipped viewport rectangle. */
function browserPanelSnapshotStyle(
  snapshot: BrowserPanelFrame,
  layer: BrowserPanelSnapshotLayer = 'popover'
): CSSProperties | undefined {
  const bounds = snapshot.viewportBounds
  if (!bounds) return undefined
  return {
    position: 'fixed',
    top: bounds.y,
    left: bounds.x,
    width: bounds.width,
    height: bounds.height,
    maxWidth: 'none',
    zIndex: layer === 'modal' ? 'calc(var(--z-modal) - 1)' : 'calc(var(--z-dropdown) - 1)',
  }
}

interface BrowserPanelSnapshotImageProps {
  snapshot: BrowserPanelFrame
  layer: BrowserPanelSnapshotLayer
  onError: () => void
}

function BrowserPanelSnapshotImage({ snapshot, layer, onError }: BrowserPanelSnapshotImageProps) {
  const style = browserPanelSnapshotStyle(snapshot, layer)
  const image = (
    <img
      src={snapshot.src}
      alt=''
      aria-hidden
      draggable={false}
      onError={onError}
      style={style}
      className={cn(
        'pointer-events-none object-fill select-none',
        style ? 'block' : 'absolute inset-0 size-full max-w-none'
      )}
    />
  )
  if (!style || typeof document === 'undefined') return image
  return createPortal(image, document.body)
}

/** Re-report unchanged bounds before the main-process visibility lease expires. */
const PANEL_HEARTBEAT_INTERVAL_MS = 1_000

/**
 * Declares how the panel's width follows the viewport, so the shell can
 * re-derive the rect during a live window resize instead of holding one that is
 * a frame stale (which shows as a gap along the panel's left edge).
 *
 * Only the width rule has to cross the bridge: a divider drag pins an inline px
 * width on the panel, otherwise its `w-1/2` class halves the viewport. The shell
 * works the rest out from the rect reported alongside this.
 */
function describeAnchor(panel: HTMLElement | null): BrowserPanelAnchor | null {
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  if (viewportWidth <= 0 || viewportHeight <= 0) return null
  const pinned = panel?.style.width.endsWith('px') ?? false
  return {
    viewportWidth,
    viewportHeight,
    widthRatio: pinned ? 0 : MOTHERSHIP_WIDTH.DEFAULT_RATIO,
  }
}

interface BrowserSessionProps {
  visible: boolean
  scopeId: string
  onOverlayControllerChange?: (controller: BrowserPanelOverlayController | null) => void
}

/** A suspended scope never leases native compositor bounds. */
function shouldReportBrowserBounds(visible: boolean, suspended: boolean): boolean {
  return visible && !suspended
}

/**
 * Whether the omnibox suggestion list may be shown, which is not the same
 * question as whether it has anything to show.
 *
 * Ranking a list is synchronous; making it clickable is not. The rows hang over
 * the native page, so a click only reaches them once the shell has swapped that
 * page for its captured frame — and that handshake can fail (a capture that
 * never lands, a decode or paint that times out, a hide the shell refuses).
 * Gating on the row count alone painted the list *underneath* the
 * WebContentsView on those failures: visible, arrow-key navigable, and silently
 * swallowing every click below the toolbar, while rows still inside the chrome
 * kept working.
 *
 * The other browser popovers survive the same failure because each hands
 * `requestOverlay` a native Electron menu to fall back to. An omnibox dropdown
 * has no native equivalent, so its fallback is a no-op and failure has to mean
 * "do not open" rather than "open something unusable".
 *
 * Keyed on the live overlay rather than on the request's result: the lease is
 * also lost when a modal seizes the frame or another popover takes it, neither
 * of which re-runs the request.
 */
function shouldOpenUrlSuggestions(
  activeOverlay: BrowserPanelOverlay | null,
  suggestionCount: number
): boolean {
  return activeOverlay === 'suggestions' && suggestionCount > 0
}

interface OmniboxPointerSelection {
  pointerId: number
  originX: number
  originY: number
}

export function BrowserSession({
  visible,
  scopeId,
  onOverlayControllerChange,
}: BrowserSessionProps) {
  const { theme } = useTheme()
  const [appearanceTheme, setAppearanceTheme] = useState<DesktopAppearanceTheme | null>(null)
  const [themeNoticeVersion, setThemeNoticeVersion] = useState(0)
  const reportedBrowserThemeRef = useRef<ReturnType<typeof resolveDesktopAppearanceTheme> | null>(
    null
  )
  // Read the panel's own bucket instead of the store's active projection.
  // Chat navigation activates the desktop scope in an effect, so the projection
  // can still describe the previous chat during the first render of this keyed
  // panel. Direct selection prevents that one render from showing or acting on
  // another chat's tabs.
  const pageState = useBrowserSessionStore((state) => state.sessions[scopeId]?.pageState ?? null)
  const activeTabId = useBrowserSessionStore(
    (state) => state.sessions[scopeId]?.activeTabId ?? null
  )
  const suspended = useBrowserSessionStore((state) => state.sessions[scopeId]?.suspended ?? false)
  const tabs = useBrowserSessionStore((state) => state.sessions[scopeId]?.tabs)
  const activeTab = tabs?.find((tab) => tab.tabId === activeTabId)
  const showEmptyState = Boolean(
    pageState &&
    !pageState.loading &&
    !pageState.issue &&
    (!pageState.url || pageState.url === 'about:blank')
  )
  const hasRendererPage = Boolean(pageState?.issue) || showEmptyState
  const [importOpen, setImportOpen] = useState(false)
  const [importVersion, setImportVersion] = useState(0)
  const canImport = Boolean(getDesktopBridge()?.browserImport?.importFromChrome)
  const continueSignIn = useContinueSignIn({ scopeId, pageUrl: pageState?.url })
  const mediaPermissionRequest = pageState?.mediaPermissionRequest
  const sitePermissionRequest = pageState?.sitePermissionRequest
  const permissionRequest = sitePermissionRequest ?? mediaPermissionRequest
  const pagePrompt = pageState?.prompt
  const panelRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  // Lets the occlusion handshake reject a capture taken before a modal's
  // scroll lock reflowed the panel — painting that stale rect is the flash.
  const getHostRect = useCallback(() => hostRef.current?.getBoundingClientRect() ?? null, [])
  const urlInputRef = useRef<HTMLInputElement>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const toolbarMenuButtonRef = useRef<HTMLButtonElement>(null)
  const omniboxFocusRafRef = useRef<number | null>(null)
  const omniboxPointerSelectionRef = useRef<OmniboxPointerSelection | null>(null)
  const handledPermissionRequestIdsRef = useRef<Set<string> | null>(null)
  const handledPermissionRequestIds = (handledPermissionRequestIdsRef.current ??= new Set())
  const [answeredPermissionRequestId, setAnsweredPermissionRequestId] = useState<string | null>(
    null
  )
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const { navigateToSettings } = useSettingsNavigation()

  const pageUrlRef = useRef(pageState?.url ?? '')
  pageUrlRef.current = pageState?.url ?? ''
  /** Non-null while the user is editing the URL bar; otherwise it mirrors the page. */
  const [urlDraft, setUrlDraft] = useState<string | null>(null)
  /**
   * Whether the panel is actually on screen. The panel stays mounted while
   * another resource is showing, so "mounted" no longer implies "visible".
   */
  const [panelVisible, setPanelVisible] = useState(false)
  /** Whether the shell has a saved password for the page currently open. */
  const [fillAvailable, setFillAvailable] = useState(false)
  /** The scope whose panel the shell refused because another window holds the browser. */
  const [displacedScopeId, setDisplacedScopeId] = useState<string | null>(null)
  /** Visited hosts worth suggesting, optionally decorated by imported credentials. */
  const [suggestionCorpus, setSuggestionCorpus] = useState<UrlSuggestion[]>([])
  /**
   * Highlighted row by key, or null when Enter should submit the omnibox text. A key, not an
   * index, so a row a background tab adds or removes above it never moves the highlight.
   */
  const [activeSuggestionKey, setActiveSuggestionKey] = useState<string | null>(null)
  /** Page URL captured when the current omnibox edit began. */
  const [suggestionOriginUrl, setSuggestionOriginUrl] = useState('')
  /** Whether the user has asked to see suggestions for the current omnibox edit. */
  const [suggestionsVisible, setSuggestionsVisible] = useState(false)
  /** Empty on initial focus; follows the typed text once the user edits it. */
  const [suggestionQuery, setSuggestionQuery] = useState<string | null>(null)
  /** False after a deletion, so Enter submits exactly what is left in the field. */
  const [inlineAutocomplete, setInlineAutocomplete] = useState(true)
  /** Live completions tagged with the query that produced them, so late replies cannot leak in. */
  const [searchCompletions, setSearchCompletions] = useState<{
    query: string
    values: string[]
  }>({ query: '', values: [] })
  const debouncedSuggestionQuery = useDebounce(
    suggestionQuery ?? '',
    SEARCH_SUGGESTIONS_DEBOUNCE_MS
  )
  /** Whether the find bar is docked above the page. */
  const [findOpen, setFindOpen] = useState(false)
  const {
    activeOverlay,
    snapshot: panelSnapshot,
    snapshotLayer,
    requestOverlay,
    closeOverlay,
    onSnapshotError,
    shouldKeepNativeHidden,
  } = useBrowserPanelOcclusion(scopeId, activeTabId, panelVisible, getHostRect)

  const respondToPermission = useCallback(
    (
      requestId: string,
      action: ReturnType<typeof browserPermissionResponseAction>,
      allowed: boolean
    ) => {
      if (!claimPermissionResponse(handledPermissionRequestIds, requestId)) {
        return
      }
      setAnsweredPermissionRequestId(requestId)
      sendBrowserPanelAction(action, { requestId, allowed }, scopeId)
    },
    [scopeId]
  )

  useEffect(() => {
    if (visible || !permissionRequest) return
    respondToPermission(
      permissionRequest.requestId,
      browserPermissionResponseAction(permissionRequest),
      false
    )
  }, [permissionRequest, respondToPermission, visible])

  // The shell answers page dialogs and refuses page prompts until this renderer declares it shows them.
  useEffect(() => {
    sendBrowserPanelAction('enable-page-dialogs', { pagePrompts: true }, scopeId)
  }, [scopeId])
  const answerPageDialog = (requestId: string, accept: boolean) =>
    sendBrowserPanelAction('respond-dialog', { requestId, allowed: accept }, scopeId)
  const respondToPagePrompt = (requestId: string, response: BrowserPagePromptResponse) =>
    sendBrowserPanelAction('respond-prompt', { requestId, response }, scopeId)

  const permissionModalOpen = shouldShowBrowserPermissionRequest(
    permissionRequest?.requestId,
    answeredPermissionRequestId,
    visible
  )

  // The resource picker lives above this component in the panel tab bar. Give
  // that one external browser overlay access to the same capture/hide handshake
  // as the browser's own menus, without restoring a document-wide observer.
  useEffect(() => {
    if (!onOverlayControllerChange) return
    onOverlayControllerChange({ requestOverlay, closeOverlay })
    return () => onOverlayControllerChange(null)
  }, [closeOverlay, onOverlayControllerChange, requestOverlay])

  useEffect(() => onBrowserFillAvailability(setFillAvailable, scopeId), [scopeId])

  useEffect(
    () =>
      onBrowserPanelDisplaced(
        (displaced) => setDisplacedScopeId(displaced ? scopeId : null),
        scopeId
      ),
    [scopeId]
  )

  useEffect(() => {
    let active = true
    void loadDesktopBrowserAppearanceTheme().then((next) => {
      if (active) setAppearanceTheme(next)
    })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => onBrowserAppearanceThemeChanged((next) => setAppearanceTheme(next)), [])

  useEffect(
    () =>
      onBrowserToolbarCommand((command) => {
        if (command === 'import') {
          setImportOpen(true)
          return
        }
        navigateToSettings({
          section: 'browser',
          ...(command === 'passwords' ? { browserView: 'passwords' } : {}),
        })
      }, scopeId),
    [navigateToSettings, scopeId]
  )

  useEffect(
    () =>
      onBrowserAddToChat((payload) => {
        const context = browserSelectionContext(payload)
        if (context) addMothershipContext(context)
      }, scopeId),
    [scopeId]
  )

  useEffect(
    () =>
      onBrowserAddPageToChat(
        ({ tabId, url, title }) =>
          addMothershipContext({
            kind: 'browser_tab',
            tabId,
            label: title ? truncateSelectionTitle(title) : 'Browser',
            ...(url ? { url } : {}),
          }),
        scopeId
      ),
    [scopeId]
  )

  // Reloaded whenever the panel comes back on screen, so an import or a fresh
  // sign-in elsewhere in the app shows up without a reload.
  useEffect(() => {
    if (!panelVisible) return
    let active = true
    void loadBrowserSuggestionSources().then(({ sessions, credentials, sites }) => {
      if (active) setSuggestionCorpus(mergeSuggestionSources(sessions, credentials, sites))
    })
    return () => {
      active = false
    }
  }, [panelVisible, importVersion])

  /** Debounced live completions never block the immediate local/search row. */
  useEffect(() => {
    const query = debouncedSuggestionQuery.trim()
    if (!suggestionsVisible || !isSearchQueryInput(query)) {
      setSearchCompletions({ query: '', values: [] })
      return
    }

    let active = true
    void loadBrowserSearchSuggestions(query).then((values) => {
      if (active) setSearchCompletions({ query, values })
    })
    return () => {
      active = false
    }
  }, [debouncedSuggestionQuery, suggestionsVisible])

  useEffect(() => {
    if (appearanceTheme) {
      const next = resolveDesktopAppearanceTheme(appearanceTheme, theme)
      if (isBrowserTheme(next)) reportBrowserTheme(next)
      if (reportedBrowserThemeRef.current && reportedBrowserThemeRef.current !== next) {
        setThemeNoticeVersion((version) => version + 1)
      }
      reportedBrowserThemeRef.current = next
    }
  }, [appearanceTheme, theme])

  // Renderer-owned browser chrome claims shortcuts only after real user
  // interaction. The desktop shell observes focus in the native page itself.
  useEffect(() => {
    const panel = panelRef.current
    if (!panel || !panelVisible) return
    return trackPanelFocus(panel, (focused) => reportBrowserPanelFocused(focused, scopeId))
  }, [panelVisible, scopeId])

  const focusOmnibox = useCallback((mode: BrowserOmniboxFocusMode) => {
    // Selecting an existing URL means the user is choosing where to go next,
    // exactly like clicking the omnibox. A freshly opened blank tab stays
    // quiet until the user clicks or types.
    setSuggestionsVisible(mode === 'select')
    setSuggestionQuery(mode === 'select' ? '' : null)
    setActiveSuggestionKey(null)
    setSuggestionOriginUrl(mode === 'clear' ? '' : pageUrlRef.current)
    setUrlDraft(mode === 'clear' ? '' : pageUrlRef.current)
    if (omniboxFocusRafRef.current !== null) {
      cancelAnimationFrame(omniboxFocusRafRef.current)
    }
    omniboxFocusRafRef.current = requestAnimationFrame(() => {
      omniboxFocusRafRef.current = null
      if (!visibleRef.current) return
      urlInputRef.current?.focus()
      urlInputRef.current?.select()
    })
  }, [])

  useEffect(() => onBrowserOmniboxFocus(focusOmnibox, scopeId), [focusOmnibox, scopeId])

  // A blank tab the user opened from the resource strip gets the omnibox once
  // it is on screen, the way Chrome's new-tab page does. Cmd+T arrives from the
  // shell above. A blank tab the agent opened must never take the caret.
  useEffect(() => {
    if (!visible || !activeTabId) return
    const claimFocusRequest = () => {
      if (takeBrowserOmniboxFocusRequest(activeTabId, scopeId)) focusOmnibox('clear')
    }
    claimFocusRequest()
    return onBrowserOmniboxFocusRequest(claimFocusRequest)
  }, [activeTabId, focusOmnibox, scopeId, visible])

  // Sim owns keyboard events while its renderer has focus. Claim Cmd+L here
  // before the workspace's global "Go to Logs" command can navigate away.
  useEffect(() => {
    if (!panelVisible || !activeTabId) return
    return onFocusVisibleBrowserOmnibox(() => focusOmnibox('select'))
  }, [activeTabId, focusOmnibox, panelVisible])

  useEffect(() => {
    return () => {
      if (omniboxFocusRafRef.current !== null) {
        cancelAnimationFrame(omniboxFocusRafRef.current)
      }
    }
  }, [])

  // The page is a separate WebContentsView, so clicking it blurs this renderer
  // without reliably blurring its active DOM input. Collapse the selection as
  // the renderer hands focus to the native page.
  useEffect(() => {
    const handleWindowBlur = () => {
      const input = urlInputRef.current
      if (!input) return
      clearOmniboxSelection(input)
      input.blur()
    }
    window.addEventListener('blur', handleWindowBlur)
    return () => window.removeEventListener('blur', handleWindowBlur)
  }, [])

  /**
   * Opens the find bar, or re-selects it when it is already open — pressing
   * Mod+F twice in Chrome selects the existing query so the next keystroke
   * replaces it.
   */
  const openFind = useCallback(() => {
    setFindOpen(true)
    requestAnimationFrame(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
  }, [])

  /** Every toolbar menu action closes the overlay first, then runs. */
  const afterToolbarClose = (action: () => void) => () => void closeOverlay('toolbar').then(action)

  // Mod+F reaches the panel two different ways and neither sees the other: with
  // the embedded page focused the keystroke never becomes a renderer key event
  // at all (the shell intercepts it and calls back), and with Sim's own chrome
  // focused the shell never sees it. Both land here.
  useEffect(() => {
    return onBrowserFindOpen(openFind, scopeId)
  }, [openFind, scopeId])

  useEffect(() => {
    return onBrowserFindClose(() => setFindOpen(false), scopeId)
  }, [scopeId])

  /** Installed shells without Ask About This Page get neither the button nor the shortcut. */
  const canAskAboutPage = supportsBrowserPanelAction('ask-about-page')

  /** Whether a page is open to ask about; the button and the shortcut share it. */
  const hasPage = Boolean(pageState) && !showEmptyState

  /** The shell attaches the page, with its live selection if it has one. */
  const askAboutPage = useCallback(() => {
    if (canAskAboutPage && hasPage) sendBrowserPanelAction('ask-about-page', {}, scopeId)
  }, [canAskAboutPage, hasPage, scopeId])

  useEffect(() => {
    if (!panelVisible) return
    const panel = panelRef.current
    if (!panel) return
    const handleShortcut = (event: KeyboardEvent) => {
      if (!hasPrimaryModifier(event) || event.altKey || event.shiftKey) return
      // Caps Lock makes `key` 'F'. The shell-side handler already lowercases,
      // so without this Mod+F worked with the page focused and silently did
      // nothing with Sim's own chrome focused.
      const key = event.key.toLowerCase()
      if (key === 'f') {
        event.preventDefault()
        openFind()
      } else if (key === 'e' && canAskAboutPage) {
        event.preventDefault()
        askAboutPage()
      }
    }
    panel.addEventListener('keydown', handleShortcut)
    return () => panel.removeEventListener('keydown', handleShortcut)
  }, [panelVisible, openFind, askAboutPage, canAskAboutPage])

  // Unmounting the bar strands focus on a removed node; the shell hands it back
  // to the page when it stops the find, which is where native focus is owned.
  const closeFind = useCallback(() => setFindOpen(false), [])

  // Keep the embedded view glued to the host rect without forcing layout on
  // every animation frame. ResizeObserver covers panel drags/transitions and
  // reports synchronously — its callbacks run post-layout, so the measure is
  // free and the bounds reach the main process within the same frame as the
  // layout change (deferring to the next rAF made the native view trail a
  // live panel drag by a full frame). Viewport resize and captured scroll
  // fire pre-layout, so those defer to rAF for a clean measure. A one-second
  // heartbeat renews the main-process visibility lease while the window is
  // visible; a hidden window releases it at once and reclaims it when shown.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    // Hidden behind another resource: the native view has nowhere to sit, so
    // report it gone once and install none of the scroll/resize/heartbeat
    // machinery below — all of which would otherwise fire on every scroll and
    // resize anywhere in the app, for a panel nobody can see.
    if (!shouldReportBrowserBounds(visible, suspended)) {
      setPanelVisible(false)
      reportBrowserPanelBounds(null, null, scopeId)
      return
    }
    if (hasRendererPage) {
      setPanelVisible(true)
      reportBrowserPanelBounds(null, null, scopeId)
      return
    }
    // Resolved once: the panel is a stable ancestor for this effect's lifetime,
    // and only its inline width changes.
    const panel = host.closest<HTMLElement>('[data-mothership-panel]')

    let rafId: number | null = null
    let forceNextReport = false
    let last = ''
    let disposed = false
    let occlusionRequest = 0
    const atomicPanelOcclusion = supportsAtomicBrowserPanelOcclusion()
    const hasRequestedOcclusion = () =>
      atomicPanelOcclusion && (hasNativeSurfaceOcclusion() || shouldKeepNativeHidden())
    let occlusionPresent = hasRequestedOcclusion()
    // A full-screen marker can exist before this Browser reports its first
    // rect. In that path this bounds effect acquires a serialized hidden lease
    // before attaching geometry, including rollback if the marker disappears
    // while Electron is still processing the hide.
    const geometryOcclusionLease = createBrowserPanelGeometryOcclusionLease((occluded) => {
      /** The snapshot controller retains ownership if a tooltip or menu outlives the modal. */
      if (!occluded && shouldKeepNativeHidden()) return Promise.resolve(true)
      return setBrowserPanelOccluded(occluded, scopeId, occluded).catch(() => false)
    })

    const commitGeometry = (
      bounds: BrowserPanelBounds,
      anchor: BrowserPanelAnchor | null,
      force: boolean
    ) => {
      // An occlusion handshake can settle after the window hid; the lease stays released.
      if (disposed || document.visibilityState === 'hidden') return
      setPanelVisible(true)
      const key = `${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}`
      if (force || key !== last) {
        last = key
        reportBrowserPanelBounds(bounds, anchor, scopeId)
      }
    }

    const releaseBounds = () => {
      if (last === 'hidden') return
      last = 'hidden'
      reportBrowserPanelBounds(null, null, scopeId)
    }

    const reportGeometry = (force: boolean) => {
      if (document.visibilityState === 'hidden') return
      const rect = host.getBoundingClientRect()
      const bounds = {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }
      // A zero-size host means the panel has visually collapsed (e.g. the
      // w-0 transition finished). Report null so the native view — which
      // floats above all renderer content — hides now instead of lingering
      // at its last sliver of a rect until the visibility lease expires.
      if (bounds.width <= 0 || bounds.height <= 0) {
        occlusionRequest++
        geometryOcclusionLease.assumeRevealed()
        void geometryOcclusionLease.setDesired(false)
        setPanelVisible(false)
        releaseBounds()
        return
      }

      const anchor = describeAnchor(panel)
      const nativeSurfaceOcclusionPresent = hasRequestedOcclusion()
      const request = ++occlusionRequest

      if (
        nativeSurfaceOcclusionPresent ||
        geometryOcclusionLease.isOccluded() ||
        geometryOcclusionLease.isTransitioning()
      ) {
        // A Browser becoming visible while a modal is already mounted has no
        // painted snapshot to swap. Establish the native hidden lease first,
        // then report bounds: the WebContentsView is attached hidden from its
        // very first compositor frame. This also reasserts the lease after a
        // minimized/throttled window temporarily loses its bounds.
        //
        // The reassert must be REAL, not deduped. Main's bounds lease expires
        // after 2.5s of missed reports (renderer jank, a skipped commit) and
        // resets panelOccluded — while this side still remembers `applied:
        // true`. Without dropping that belief, setDesired(true) is a no-op,
        // the next bounds commit lays out an unoccluded native view, and the
        // browser punches above the still-open overlay. Forgetting `applied`
        // reasserts the lease for modals and painted transient overlays on each
        // heartbeat, recovering main-side lease loss within a second.
        if (nativeSurfaceOcclusionPresent) geometryOcclusionLease.assumeRevealed()
        void geometryOcclusionLease.setDesired(nativeSurfaceOcclusionPresent).then((settled) => {
          if (disposed) return
          const latestOcclusionPresent = hasRequestedOcclusion()
          if (
            request !== occlusionRequest ||
            latestOcclusionPresent !== nativeSurfaceOcclusionPresent
          ) {
            scheduleGeometryReport(true)
            return
          }
          if (!settled) return
          commitGeometry(bounds, anchor, force)
        })
        return
      }

      commitGeometry(bounds, anchor, force)
    }

    const scheduleGeometryReport = (force = false) => {
      forceNextReport ||= force
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        const shouldForce = forceNextReport
        forceNextReport = false
        reportGeometry(shouldForce)
      })
    }

    const handleGeometryChange = () => scheduleGeometryReport()
    // A chat may be open in more than one app window. Reclaim the singleton
    // native view as soon as this window receives OS focus instead of waiting
    // for the next one-second lease heartbeat; menu shortcuts arrive sooner.
    const handleWindowFocus = () => scheduleGeometryReport(true)
    const resizeObserver = new ResizeObserver(() => reportGeometry(false))
    const occlusionObserver = new MutationObserver((records) => {
      if (!mutationsTouchNativeSurfaceOcclusion(records)) return
      const next = hasRequestedOcclusion()
      if (next === occlusionPresent) return
      occlusionPresent = next
      scheduleGeometryReport(true)
    })
    resizeObserver.observe(host)
    if (atomicPanelOcclusion) {
      occlusionObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-native-surface-occlusion'],
      })
    }
    window.addEventListener('resize', handleGeometryChange)
    window.addEventListener('scroll', handleGeometryChange, true)
    window.addEventListener('focus', handleWindowFocus)

    let heartbeatTimer: number | null = null
    const syncHeartbeat = () => {
      if (document.visibilityState === 'hidden') {
        if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer)
        heartbeatTimer = null
        // An occlusion handshake still in flight must not report the rect from before the hide.
        occlusionRequest++
        releaseBounds()
        return
      }
      if (heartbeatTimer === null) {
        heartbeatTimer = window.setInterval(
          () => scheduleGeometryReport(true),
          PANEL_HEARTBEAT_INTERVAL_MS
        )
      }
      scheduleGeometryReport(true)
    }
    document.addEventListener('visibilitychange', syncHeartbeat)
    syncHeartbeat()

    return () => {
      disposed = true
      occlusionRequest++
      resizeObserver.disconnect()
      occlusionObserver.disconnect()
      window.removeEventListener('resize', handleGeometryChange)
      window.removeEventListener('scroll', handleGeometryChange, true)
      window.removeEventListener('focus', handleWindowFocus)
      document.removeEventListener('visibilitychange', syncHeartbeat)
      if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer)
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
      }
      geometryOcclusionLease.assumeRevealed()
      void geometryOcclusionLease.setDesired(false)
      reportBrowserPanelBounds(null, null, scopeId)
    }
  }, [hasRendererPage, visible, suspended, scopeId, shouldKeepNativeHidden])

  /**
   * Programmatic focus on a new tab keeps the omnibox ready for typing without
   * opening this list. A pointer interaction or typed edit opts into suggestions.
   */
  const suggestions = useMemo((): OmniboxSuggestion[] => {
    if (!suggestionsVisible || suggestionQuery === null) return []
    const query = suggestionQuery.trim()
    const live = searchCompletions.query === query ? searchCompletions.values : []
    return buildOmniboxSuggestions(suggestionQuery, {
      sites: suggestionCorpus,
      tabs,
      searchCompletions: live,
      inlineAutocomplete,
    })
  }, [
    inlineAutocomplete,
    searchCompletions,
    suggestionCorpus,
    suggestionQuery,
    suggestionsVisible,
    tabs,
  ])

  const activeIndex =
    activeSuggestionKey === null
      ? -1
      : suggestions.findIndex((row) => omniboxSuggestionKey(row) === activeSuggestionKey)
  const activeSuggestion = activeIndex < 0 ? null : activeIndex
  const keyAt = (index: number | null) => {
    const row = index === null ? undefined : suggestions[index]
    return row ? omniboxSuggestionKey(row) : null
  }

  // A new query, or a change in which row means what was typed, re-picks the
  // highlight; rows a background tab or a late completion add never move it.
  // Before paint, so a typed character never flashes without its inline completion.
  const initialHighlightKey = keyAt(
    initialOmniboxHighlight(suggestions, suggestionQuery ?? '', suggestionOriginUrl)
  )
  useLayoutEffect(() => {
    setActiveSuggestionKey(initialHighlightKey)
  }, [suggestionOriginUrl, suggestionQuery, initialHighlightKey])

  // The suggestion list is renderer UI that extends over the native page.
  // Keep the page's exact captured frame underneath it while it is open so
  // pointer events reach the Sim popover instead of the WebContentsView.
  useEffect(() => {
    if (mediaPermissionRequest || sitePermissionRequest || pagePrompt) {
      void closeOverlay('suggestions')
      return
    }
    if (hasRendererPage) {
      void closeOverlay('suggestions')
      return
    }
    if (suggestions.length > 0) {
      void requestOverlay('suggestions', () => {})
      return
    }
    void closeOverlay('suggestions')
  }, [
    closeOverlay,
    hasRendererPage,
    mediaPermissionRequest,
    pagePrompt,
    requestOverlay,
    sitePermissionRequest,
    suggestions.length,
  ])

  const suggestionsOpen = hasRendererPage
    ? suggestions.length > 0
    : shouldOpenUrlSuggestions(activeOverlay, suggestions.length)

  const leadingSuggestion = suggestionsOpen && activeSuggestion === 0 ? suggestions[0] : undefined
  const inlineCompletion =
    leadingSuggestion?.kind === 'site' ? (leadingSuggestion.inlineCompletion ?? '') : ''
  const typedValue = urlDraft ?? pageState?.url ?? ''
  const pageAddress = urlDraft === null && pageState ? hostFirstUrl(pageState.url) : null

  // The completion is selected after the caret, so the next keystroke replaces it.
  useLayoutEffect(() => {
    const input = urlInputRef.current
    if (!inlineCompletion || !input || input.ownerDocument.activeElement !== input) return
    input.setSelectionRange(typedValue.length, typedValue.length + inlineCompletion.length)
  }, [inlineCompletion, typedValue])

  const canStop = Boolean(pageState?.loading) && supportsBrowserPanelAction('stop')

  const closeOmnibox = () => {
    setSuggestionsVisible(false)
    setSuggestionQuery(null)
    setActiveSuggestionKey(null)
    setSuggestionOriginUrl('')
    urlInputRef.current?.blur()
  }

  const navigateTo = (url: string) => {
    sendBrowserPanelAction('navigate', { url }, scopeId)
    closeOmnibox()
  }

  const openSuggestion = (suggestion: OmniboxSuggestion) => {
    if (suggestion.kind !== 'tab') {
      navigateTo(suggestion.url)
      return
    }
    sendBrowserPanelAction('switch-tab', { tabId: suggestion.tabId }, scopeId)
    closeOmnibox()
  }

  const submitUrl = () => {
    // Enter can only take a highlight from a list the user can actually see.
    const highlighted =
      suggestionsOpen && activeSuggestion !== null ? suggestions[activeSuggestion] : undefined
    if (highlighted) {
      openSuggestion(highlighted)
      return
    }
    const raw = (urlDraft ?? '').trim()
    if (raw) {
      navigateTo(resolveUrlBarInput(raw))
      return
    }
    urlInputRef.current?.blur()
  }

  const handleShowCredentials = () => {
    const rect = toolbarMenuButtonRef.current?.getBoundingClientRect()
    if (rect) showBrowserCredentialChooser({ x: rect.left, y: rect.bottom }, scopeId)
  }

  const handleShowNativeToolbarMenu = useCallback(() => {
    const rect = toolbarMenuButtonRef.current?.getBoundingClientRect()
    if (!rect) return
    showBrowserToolbarMenu({ x: rect.left, y: rect.bottom }, scopeId)
  }, [scopeId])

  return (
    <div ref={panelRef} className='flex h-full flex-col overflow-hidden'>
      {/* In a narrow panel the address would shrink to a few characters, so the toolbar tightens,
          drops the address's search icon, and leaves Ask about this page to the menu. */}
      <div className='@container/browser-toolbar relative shrink-0 border-b border-[var(--border)] bg-[var(--bg)]'>
        <div className='flex items-center gap-1 px-2.5 py-1.5 @max-sm/browser-toolbar:gap-0.5 @max-sm/browser-toolbar:px-1.5'>
          <Button
            type='button'
            variant='ghost-secondary'
            size='sm'
            aria-label='Back'
            disabled={!pageState?.canGoBack}
            className='size-[30px] shrink-0 p-0'
            onClick={() => sendBrowserPanelAction('back', {}, scopeId)}
          >
            <ArrowLeft className='size-[14px]' />
          </Button>
          <Button
            type='button'
            variant='ghost-secondary'
            size='sm'
            aria-label='Forward'
            disabled={!pageState?.canGoForward}
            className='size-[30px] shrink-0 p-0'
            onClick={() => sendBrowserPanelAction('forward', {}, scopeId)}
          >
            <ArrowRight className='size-[14px]' />
          </Button>
          <Button
            type='button'
            variant='ghost-secondary'
            size='sm'
            aria-label={canStop ? 'Stop loading' : 'Reload page'}
            className='size-[30px] shrink-0 p-0'
            onClick={() => sendBrowserPanelAction(canStop ? 'stop' : 'reload', {}, scopeId)}
          >
            {canStop ? <X className='size-[14px]' /> : <RefreshCw className='size-[14px]' />}
          </Button>
          {/* URL bar: Enter navigates the agent browser. */}
          <Popover
            open={suggestionsOpen}
            onOpenChange={(open) => {
              if (open) return
              setSuggestionsVisible(false)
              setSuggestionQuery(null)
              setActiveSuggestionKey(null)
              urlInputRef.current?.blur()
            }}
            modal={false}
          >
            <PopoverAnchor asChild>
              <div className='min-w-0 flex-1'>
                <ChipInput
                  ref={urlInputRef}
                  type='text'
                  icon={AddressSearchIcon}
                  spellCheck={false}
                  aria-label='Search Google or enter a URL — press Enter'
                  value={typedValue + inlineCompletion}
                  displayValue={
                    pageAddress ? (
                      <>
                        {pageAddress.host}
                        <span className='text-[var(--text-muted)]'>{pageAddress.rest}</span>
                      </>
                    ) : null
                  }
                  placeholder='Search Google or enter a URL'
                  autoComplete='off'
                  role='combobox'
                  aria-autocomplete='list'
                  aria-expanded={suggestionsOpen}
                  aria-controls={SUGGESTIONS_LIST_ID}
                  aria-activedescendant={
                    suggestionsOpen && activeSuggestion !== null
                      ? suggestionRowId(activeSuggestion)
                      : undefined
                  }
                  onPointerDown={(event) => {
                    if (omniboxFocusRafRef.current !== null) {
                      cancelAnimationFrame(omniboxFocusRafRef.current)
                      omniboxFocusRafRef.current = null
                    }
                    omniboxPointerSelectionRef.current =
                      event.button === 0 && document.activeElement !== event.currentTarget
                        ? {
                            pointerId: event.pointerId,
                            originX: event.clientX,
                            originY: event.clientY,
                          }
                        : null
                    setSuggestionsVisible(true)
                    if (
                      document.activeElement !== event.currentTarget ||
                      suggestionQuery === null
                    ) {
                      setSuggestionOriginUrl(pageState?.url ?? '')
                      setSuggestionQuery('')
                    }
                  }}
                  onPointerMove={(event) => {
                    const pending = omniboxPointerSelectionRef.current
                    if (!pending || pending.pointerId !== event.pointerId) return
                    const hasSelection =
                      event.currentTarget.selectionStart !== event.currentTarget.selectionEnd
                    if (
                      hasSelection ||
                      exceededOmniboxDragThreshold(
                        pending.originX,
                        pending.originY,
                        event.clientX,
                        event.clientY
                      )
                    ) {
                      omniboxPointerSelectionRef.current = null
                    }
                  }}
                  onPointerUp={(event) => {
                    const pending = omniboxPointerSelectionRef.current
                    omniboxPointerSelectionRef.current = null
                    if (pending?.pointerId === event.pointerId && event.button === 0) {
                      event.currentTarget.select()
                    }
                  }}
                  onPointerCancel={() => {
                    omniboxPointerSelectionRef.current = null
                  }}
                  onChange={(event) => {
                    const { nativeEvent } = event
                    // A deletion means "what I typed", and an IME composition must
                    // never have text written into it.
                    setInlineAutocomplete(
                      !(
                        nativeEvent instanceof InputEvent &&
                        (nativeEvent.isComposing ||
                          /^(delete|insertComposition)/.test(nativeEvent.inputType))
                      )
                    )
                    setSuggestionsVisible(true)
                    setSuggestionQuery(event.target.value)
                    setSearchCompletions({ query: '', values: [] })
                    setUrlDraft(event.target.value)
                    // The old highlight pointed at a row that may no longer be
                    // in the list, let alone in the same position.
                    setActiveSuggestionKey(null)
                  }}
                  onFocus={(event) => {
                    setUrlDraft((current) => current ?? pageState?.url ?? '')
                    setSuggestionOriginUrl(pageState?.url ?? '')
                    setSuggestionQuery('')
                    if (!omniboxPointerSelectionRef.current) {
                      selectFocusedOmniboxOnNextFrame(event.currentTarget)
                    }
                  }}
                  onBlur={(event) => {
                    omniboxPointerSelectionRef.current = null
                    clearOmniboxSelection(event.currentTarget)
                    setSuggestionsVisible(false)
                    setSuggestionQuery(null)
                    setUrlDraft(null)
                    setActiveSuggestionKey(null)
                    setSuggestionOriginUrl('')
                  }}
                  onKeyDown={(event) => {
                    event.stopPropagation()
                    if (
                      canAskAboutPage &&
                      hasPrimaryModifier(event) &&
                      !event.altKey &&
                      !event.shiftKey &&
                      event.key.toLowerCase() === 'e'
                    ) {
                      event.preventDefault()
                      askAboutPage()
                      return
                    }
                    // Keys during an IME composition edit the composed text, not the URL.
                    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      // Never move a highlight through a list that is not on screen.
                      if (!suggestionsOpen) return
                      // Otherwise the caret jumps to either end of the text.
                      event.preventDefault()
                      setActiveSuggestionKey(
                        keyAt(
                          moveActiveIndex(
                            activeSuggestion,
                            event.key === 'ArrowDown' ? 1 : -1,
                            suggestions.length
                          )
                        )
                      )
                      return
                    }
                    if (event.key === 'Enter') submitUrl()
                    if (event.key === 'Escape') {
                      // Back out one step at a time, as Chrome does: the
                      // highlight, then the edited text, then the omnibox.
                      if (activeSuggestion !== null) {
                        setActiveSuggestionKey(null)
                      } else if ((urlDraft ?? '') !== (pageState?.url ?? '')) {
                        setUrlDraft(pageState?.url ?? '')
                        setSuggestionsVisible(false)
                        selectFocusedOmniboxOnNextFrame(event.currentTarget)
                      } else {
                        urlInputRef.current?.blur()
                      }
                    }
                  }}
                />
              </div>
            </PopoverAnchor>
            <PopoverContent
              id={SUGGESTIONS_LIST_ID}
              align='start'
              side='bottom'
              sideOffset={4}
              className='w-[max(var(--radix-popover-trigger-width),320px)] p-1'
              // Focus has to stay in the omnibox: the user is still typing, and
              // the list is driven by arrow keys rather than by tabbing into it.
              onOpenAutoFocus={(event) => event.preventDefault()}
              // The omnibox backs out of Escape one step at a time itself; closing
              // here first would blur it and skip those steps.
              onEscapeKeyDown={(event) => event.preventDefault()}
              onInteractOutside={(event) => {
                if (event.target === urlInputRef.current) event.preventDefault()
              }}
            >
              {suggestions.map((suggestion, index) => (
                <PopoverItem
                  key={omniboxSuggestionKey(suggestion)}
                  id={suggestionRowId(index)}
                  role='option'
                  aria-selected={index === activeSuggestion}
                  active={index === activeSuggestion}
                  // Without this the input blurs first, which closes the list
                  // and the click lands on nothing.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => openSuggestion(suggestion)}
                >
                  <div className='flex w-full min-w-0 items-center gap-2'>
                    {suggestion.kind === 'search' ? (
                      <>
                        <Search className='size-4 shrink-0 text-[var(--text-icon)]' />
                        <OverflowText label={suggestion.query} className='min-w-0 flex-1' />
                        <span className='shrink-0 text-[var(--text-muted)]'>Search Google</span>
                      </>
                    ) : suggestion.kind === 'tab' ? (
                      <>
                        <Favicon
                          host={suggestion.hostname}
                          className='size-4 shrink-0 rounded-[3px]'
                          fallback={<Globe className='size-4 shrink-0 text-[var(--text-icon)]' />}
                        />
                        <OverflowText
                          label={suggestion.title || suggestion.hostname}
                          className='min-w-0 flex-1'
                        />
                        <span className='shrink-0 text-[var(--text-muted)]'>Switch to tab</span>
                      </>
                    ) : (
                      <BrowserSuggestionIcon suggestion={suggestion} />
                    )}
                    {suggestion.kind === 'site' && suggestion.name ? (
                      <div className='flex min-w-0 flex-1 items-center gap-1.5'>
                        <span className='min-w-0 flex-1 truncate'>{suggestion.name}</span>
                        <span className='max-w-[45%] shrink-0 truncate text-[var(--text-muted)]'>
                          — {suggestion.hostname}
                        </span>
                      </div>
                    ) : suggestion.kind === 'site' ? (
                      <span className='truncate'>{suggestion.hostname}</span>
                    ) : null}
                  </div>
                </PopoverItem>
              ))}
            </PopoverContent>
          </Popover>
          {canAskAboutPage && (
            <Button
              type='button'
              variant='ghost-secondary'
              size='sm'
              aria-label='Ask about this page'
              title={`Ask about this page (${formatShortcut('E')})`}
              disabled={!hasPage}
              className='size-[30px] shrink-0 p-0 @max-sm/browser-toolbar:hidden'
              onClick={askAboutPage}
            >
              <MessageSquareText className='size-[14px]' />
            </Button>
          )}
          <BrowserDownloads
            scopeId={scopeId}
            open={activeOverlay === 'downloads'}
            requestOpen={(fallback) => void requestOverlay('downloads', fallback)}
            onClose={() => void closeOverlay('downloads')}
          />
          <DropdownMenu
            open={activeOverlay === 'toolbar'}
            modal={false}
            onOpenChange={(open) => {
              if (open) void requestOverlay('toolbar', handleShowNativeToolbarMenu)
              else void closeOverlay('toolbar')
            }}
          >
            <DropdownMenuTrigger asChild>
              <button
                ref={toolbarMenuButtonRef}
                type='button'
                aria-label='Browser menu'
                title='Browser menu'
                className={cn(chipVariants(), 'shrink-0')}
              >
                <MoreHorizontal className='size-[14px] shrink-0 text-[var(--text-icon)]' />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align='end'
              sideOffset={5}
              className='w-[300px]'
              // The menu's deferred focus restoration otherwise races the
              // find input opened by its own action and returns focus here.
              onCloseAutoFocus={(event) => event.preventDefault()}
            >
              <DropdownMenuItem onSelect={afterToolbarClose(openFind)}>
                Find in Page
                <DropdownMenuShortcut>{formatShortcut('F')}</DropdownMenuShortcut>
              </DropdownMenuItem>
              {canAskAboutPage && (
                <DropdownMenuItem onSelect={afterToolbarClose(askAboutPage)} disabled={!hasPage}>
                  Ask About This Page
                  <DropdownMenuShortcut>{formatShortcut('E')}</DropdownMenuShortcut>
                </DropdownMenuItem>
              )}
              {activeTab && (activeTab.audible || activeTab.muted) && (
                <DropdownMenuItem
                  onSelect={afterToolbarClose(() =>
                    sendBrowserPanelAction(
                      'set-audio-muted',
                      { tabId: activeTab.tabId, muted: !activeTab.muted },
                      scopeId
                    )
                  )}
                >
                  {activeTab.muted ? 'Unmute Tab' : 'Mute Tab'}
                </DropdownMenuItem>
              )}
              <BrowserContinueSignInMenuItems
                controller={continueSignIn}
                afterClose={afterToolbarClose}
              />
              <DropdownMenuSeparator />
              <ResourceZoomMenuItems
                onZoomIn={afterToolbarClose(() => sendBrowserPanelAction('zoom-in', {}, scopeId))}
                onZoomOut={afterToolbarClose(() => sendBrowserPanelAction('zoom-out', {}, scopeId))}
                onActualSize={afterToolbarClose(() =>
                  sendBrowserPanelAction('zoom-reset', {}, scopeId)
                )}
              />
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={afterToolbarClose(handleShowCredentials)}
                disabled={!fillAvailable}
              >
                Fill Saved Password
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={afterToolbarClose(() =>
                  navigateToSettings({ section: 'browser', browserView: 'passwords' })
                )}
              >
                Passwords
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={afterToolbarClose(() => setImportOpen(true))}
                disabled={!canImport}
              >
                Import Passwords
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={afterToolbarClose(() => navigateToSettings({ section: 'browser' }))}
              >
                Browser Settings
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {/* Docked under the toolbar, like the notices, so the address keeps its width. */}
        {findOpen && (
          <div className='flex justify-end border-t border-[var(--border)] px-2.5 py-1.5'>
            <BrowserFindBar inputRef={findInputRef} onClose={closeFind} scopeId={scopeId} />
          </div>
        )}
        {themeNoticeVersion > 0 && (
          <BrowserThemeNotice key={themeNoticeVersion} scopeId={scopeId} />
        )}
        <BrowserContinueSignInNotice controller={continueSignIn} />
        {pageState?.appLaunchNotice && (
          <BrowserAppLaunchNoticeBar
            key={pageState.appLaunchNotice.requestId}
            notice={pageState.appLaunchNotice}
            onRespond={respondToPagePrompt}
          />
        )}
        <BrowserLoadingBar loading={Boolean(pageState?.loading)} />
      </div>
      {/* Host area: the real page is overlaid exactly on this rect, clear of the divider handle. */}
      <div
        ref={hostRef}
        className='relative ml-[var(--chat-panel-native-inset,0px)] flex-1 overflow-hidden bg-[var(--bg)]'
      >
        {panelSnapshot &&
          (snapshotLayer === 'modal' || !activeTabId || panelSnapshot.tabId === activeTabId) && (
            <BrowserPanelSnapshotImage
              snapshot={panelSnapshot}
              layer={snapshotLayer}
              onError={onSnapshotError}
            />
          )}
        {!pageState && (
          <div className='absolute inset-0 flex flex-col items-center justify-center gap-2'>
            <Globe className='size-[18px] text-[var(--text-tertiary)]' />
            <p className='text-small text-[var(--text-muted)]'>Starting browser...</p>
          </div>
        )}
        {showEmptyState && (
          <section
            aria-label='New tab'
            className='absolute inset-0 flex overflow-auto bg-[var(--bg)]'
          >
            <EmptyState
              graphic={<Globe className='size-6 text-[var(--text-icon)]' aria-hidden='true' />}
              title='Browse the web'
              description='Search or enter a URL above.'
            />
          </section>
        )}
        {pageState?.issue && (
          <BrowserPageIssueView
            issue={pageState.issue}
            focusRecovery={visible}
            onReload={() => sendBrowserPanelAction('reload', {}, scopeId)}
          />
        )}
        {panelVisible && displacedScopeId === scopeId && (
          <section
            aria-label='Browser in another window'
            className='absolute inset-0 flex overflow-auto bg-[var(--bg)]'
          >
            <EmptyState
              graphic={<Globe className='size-6 text-[var(--text-icon)]' aria-hidden='true' />}
              title='In use by another window'
              description='Click to use it in this window.'
            />
          </section>
        )}
      </div>
      <BrowserImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={async () => setImportVersion((version) => version + 1)}
      />
      <BrowserPermissionModal
        request={permissionRequest}
        open={permissionModalOpen}
        onDecision={respondToPermission}
      />
      <BrowserPageDialogModal
        dialog={pageState?.dialog}
        open={visible && !permissionModalOpen}
        onAnswer={answerPageDialog}
      />
      <BrowserPagePromptModal
        prompt={pagePrompt}
        open={visible && !permissionModalOpen && !pageState?.dialog}
        onRespond={respondToPagePrompt}
      />
    </div>
  )
}
