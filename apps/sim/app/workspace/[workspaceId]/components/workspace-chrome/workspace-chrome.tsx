'use client'

import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { applyDesktopTitleBarMode, type DesktopTitleBarMode } from '@sim/desktop-bridge'
import { Chip, cn, focusRingClass } from '@sim/emcn'
import { ArrowLeft, ArrowRight, PanelLeft, X } from '@sim/emcn/icons'
import { usePathname } from 'next/navigation'
import { rememberTimeZone } from '@/components/home/greeting'
import { formatShortcut } from '@/lib/core/utils/platform'
import { getDesktopBridge } from '@/lib/desktop'
import { SidebarChromeProvider } from '@/app/workspace/[workspaceId]/components/workspace-chrome/sidebar-chrome-context'
import { useIncidentNotice } from '@/app/workspace/[workspaceId]/components/workspace-chrome/use-incident-notice'
import { useSidebarPeek } from '@/app/workspace/[workspaceId]/components/workspace-chrome/use-sidebar-peek'
import { ChatPlanModal } from '@/app/workspace/[workspaceId]/home/components/chat-plan-modal'
import { SidebarTooltip } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-tooltip'
import { SIDEBAR_NO_MOTION_CLASS } from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'
import { isMobileViewport, isTabletViewport, useIsMobile, useIsTablet } from '@/hooks/use-is-mobile'
import { SidebarSectionsContext } from '@/hooks/use-sidebar-section-collapse'
import { useSidebarWidth } from '@/hooks/use-sidebar-width'
import { useFullscreenOriginStore } from '@/stores/fullscreen-origin/store'
import { useSearchModalStore } from '@/stores/modals/search/store'
import { useSidebarStore } from '@/stores/sidebar/store'

const FULLSCREEN_SUFFIXES = ['/upgrade'] as const

/**
 * A chat names itself in its own top bar, and a workspace or organization Home greets the viewer
 * instead of a title and keeps its mode tabs and panel toggle in the same top band, so even a
 * phone's header leaves these pages to them.
 */
const CHAT_PATH = /\/(?:search\/)?chat\/[^/]+$|^\/(?:workspace|o)\/[^/]+\/home$/

/**
 * From tablet width up, while the frame is the `navigation-overlay` group and the page wears the
 * shared top bar, the toggle's row lies over that bar's start at its height instead of above it.
 */
const NAVIGATION_OVER_TOP_BAR =
  'md:group-has-[.page-header-bar]/navigation-overlay:absolute md:group-has-[.page-header-bar]/navigation-overlay:top-0 md:group-has-[.page-header-bar]/navigation-overlay:left-0 md:group-has-[.page-header-bar]/navigation-overlay:z-10 md:group-has-[.page-header-bar]/navigation-overlay:h-12 md:group-has-[.page-header-bar]/navigation-overlay:bg-transparent'

const TITLE_SUFFIX = ' | Sim'

/** Watches the `<title>` element alone, re-attaching when the head swaps it for another. */
function subscribeToDocumentTitle(onChange: () => void) {
  const titleObserver = new MutationObserver(onChange)
  let observed: HTMLTitleElement | null = null
  const attach = () => {
    const title = document.head.querySelector('title')
    if (title === observed) return
    titleObserver.disconnect()
    observed = title
    if (title) titleObserver.observe(title, { childList: true, subtree: true, characterData: true })
    onChange()
  }
  const headObserver = new MutationObserver(attach)
  headObserver.observe(document.head, { childList: true })
  attach()
  return () => {
    headObserver.disconnect()
    titleObserver.disconnect()
  }
}

function readPageTitle() {
  const title = document.title
  return title.endsWith(TITLE_SUFFIX) ? title.slice(0, -TITLE_SUFFIX.length) : title
}

/** The page's own title (its metadata, less the site suffix), mounted only in the phone header. */
function PageTitle() {
  const title = useSyncExternalStore(subscribeToDocumentTitle, readPageTitle, () => '')
  return <span className='min-w-0 truncate text-sm text-[var(--text-primary)]'>{title}</span>
}

/**
 * The peek card's floating chrome: the popup radius and shadow (`rounded-xl`,
 * `shadow-medium`) on the `--border` hairline, at the `--z-modal` layer the app's
 * other edge-anchored panels use. The card's fill is the sidebar's own `--surface-1`,
 * so docked and floating are the same surface.
 *
 * The card hugs its content and caps at the pane height less the lane and the bottom
 * gutter — pinning both edges left a tall empty slab below short lists. It is a flex
 * column so the shell can shrink inside that cap and the sidebar's own scroll region
 * still bounds itself; see the `[data-peek]` rule in `globals.css`.
 *
 * `w-auto` shrink-wraps the inner shell, which `[data-peek]` has already put at the
 * expanded width.
 */
const PEEK_CARD_CHROME =
  'absolute top-[var(--desktop-title-bar-height)] left-2 z-[var(--z-modal)] flex max-h-[calc(100%-var(--desktop-title-bar-height)-8px)] w-auto flex-col rounded-xl border border-[var(--border)] shadow-medium'

/**
 * The divider between the rail and the content pane, dropped when there is no rail
 * beside it: collapsed to nothing in the desktop shell, where the pane sits hard
 * against the window edge. A fullscreen route drops it through React state instead,
 * since that is a navigation rather than a pre-paint attribute.
 *
 * Keyed off the ancestor attributes rather than React state on purpose: the title-bar
 * attribute is written pre-paint, so a state-driven rule would flash the line on
 * first paint before hydration settles.
 */
const CONTENT_PANE_DIVIDER =
  'border-l border-[var(--border)] [[data-sim-desktop-title-bar=inset]_[data-sidebar-collapsed]_&]:border-l-0'

interface WorkspaceChromeProps {
  children: ReactNode
  /**
   * The rail this chrome hosts. Rendered once inside the shell and never re-mounted
   * across collapse, peek, or fullscreen; it reads collapse and peek state through
   * {@link useSidebarChrome}. The workspace passes its own `Sidebar`; the organization
   * surface passes `OrganizationSidebar`.
   */
  sidebar: ReactNode
  /** Cookie-derived collapse state from the server layout; seeds the sidebar's first render. */
  initialSidebarCollapsed?: boolean
  /** The closed sidebar sections from the `sidebar_sections` cookie, for the same first render. */
  initialSidebarSections?: readonly string[]
}

const NO_SECTIONS: readonly string[] = []

/** Chromium Navigation API slice (absent from TS lib.dom). */
type ChromiumNavigation = EventTarget & { canGoBack: boolean; canGoForward: boolean }

const LANE_NAV_BUTTON = cn(
  'flex size-[var(--desktop-title-bar-control-size)] items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-40 hover-hover:bg-[var(--surface-hover)]',
  focusRingClass
)
const LANE_NAV_ICON = 'size-[var(--desktop-title-bar-control-icon-size)] text-[var(--text-icon)]'

/**
 * Back/forward history arrows in the desktop title-bar lane, right of the
 * sidebar toggle. Only the macOS shell sets the inset attribute, so the web
 * app never shows them; the shell's renderer is Chromium, so the Navigation
 * API is always there for the arrow state.
 */
function TitleBarHistoryNav() {
  const [can, setCan] = useState({ back: false, forward: false })

  useEffect(() => {
    const nav = (window as { navigation?: ChromiumNavigation }).navigation
    if (!nav) return
    let disposed = false
    // currententrychange dispatches SYNCHRONOUSLY from the history mutation
    // that caused it, which can originate inside another component's
    // useInsertionEffect (style libraries navigate during commit). Scheduling
    // state there is forbidden ("useInsertionEffect must not schedule
    // updates"), so the update defers to a microtask, which flushes after
    // the commit's synchronous work unwinds.
    const sync = () => {
      queueMicrotask(() => {
        if (!disposed) setCan({ back: nav.canGoBack, forward: nav.canGoForward })
      })
    }
    sync()
    nav.addEventListener('currententrychange', sync)
    return () => {
      disposed = true
      nav.removeEventListener('currententrychange', sync)
    }
  }, [])

  return (
    <div className='absolute top-[var(--desktop-title-bar-control-offset)] left-[calc(var(--desktop-title-bar-inset-x)+var(--desktop-title-bar-control-size)+4px)] z-30 hidden h-[var(--desktop-title-bar-control-size)] items-center gap-0.5 [-webkit-app-region:no-drag] [[data-sim-desktop-title-bar=inset]_&]:flex'>
      <button
        type='button'
        aria-label='Back'
        disabled={!can.back}
        onClick={() => window.history.back()}
        className={LANE_NAV_BUTTON}
      >
        <ArrowLeft className={LANE_NAV_ICON} />
      </button>
      <button
        type='button'
        aria-label='Forward'
        disabled={!can.forward}
        onClick={() => window.history.forward()}
        className={LANE_NAV_BUTTON}
      >
        <ArrowRight className={LANE_NAV_ICON} />
      </button>
    </div>
  )
}

function isFullscreenPath(pathname: string | null): boolean {
  return FULLSCREEN_SUFFIXES.some((s) => pathname?.endsWith(s))
}

/**
 * Renders the app chrome as a single persistent tree — the workspace layout and the
 * organization layout both mount it, each with its own sidebar. The sidebar is
 * always mounted; on a fullscreen route (`/upgrade`) its wrapper collapses to
 * zero width, revealing the route content. Because this component lives in the
 * layout it persists across navigations, so the rail never re-mounts.
 *
 * The docked rail and floating peek change immediately without layout animations.
 *
 * Because the chrome observes every pathname transition, it records the page a
 * fullscreen route was launched from into {@link useFullscreenOriginStore}. The
 * route's Back control reads that origin to return deterministically, so any
 * trigger that merely pushes a fullscreen route gets correct return-to-origin
 * without per-call-site wiring.
 *
 * On the macOS desktop shell, where collapsing hides the rail entirely, the same
 * wrapper doubles as the hover-peek card: hovering the title-bar sidebar toggle
 * takes it out of flow, floats it over the content inset from the window edge, and
 * re-points `--sidebar-width` at the restore width. The sidebar is never re-mounted
 * or duplicated for this — see {@link useSidebarPeek}.
 */
export function WorkspaceChrome({
  children,
  sidebar,
  initialSidebarCollapsed = false,
  initialSidebarSections = NO_SECTIONS,
}: WorkspaceChromeProps) {
  const pathname = usePathname()
  const isFullscreen = isFullscreenPath(pathname)
  const isMobile = useIsMobile()
  const isTablet = useIsTablet()
  /**
   * At tablet widths the sidebar docks off, whatever the saved collapse, and the phone's top bar
   * opens it docked beside the page. Opening it there lasts the session and never touches the
   * saved preference, which desktop widths keep using. The store owns it so the root
   * `--sidebar-width` that dialogs centre on matches what is on screen.
   */
  const tabletSidebarOpen = useSidebarStore((s) => s.tabletSidebarOpen)
  const toggleTabletSidebar = useSidebarStore((s) => s.toggleTabletSidebar)
  const tabletDocked = isTablet && tabletSidebarOpen
  const navigationId = useId()
  const navigationToggleRef = useRef<HTMLButtonElement>(null)
  const [mobileNavigationPath, setMobileNavigationPath] = useState<string | null>(null)
  const mobileNavigationOpen = isMobile && mobileNavigationPath === pathname && !isFullscreen

  if (mobileNavigationPath !== null && (mobileNavigationPath !== pathname || !isMobile)) {
    setMobileNavigationPath(null)
  }

  useEffect(() => {
    if (!mobileNavigationOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      setMobileNavigationPath(null)
      navigationToggleRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobileNavigationOpen])

  const setOrigin = useFullscreenOriginStore((s) => s.setOrigin)

  /**
   * Which title-bar treatment the host is using. `inset` is the macOS desktop shell,
   * where collapsing hides the rail entirely (`--sidebar-collapsed-width: 0`) — the
   * only host where the hover-peek applies. `null` is the web app (icon rail).
   */
  const [titleBarMode, setTitleBarMode] = useState<DesktopTitleBarMode>(null)

  /**
   * The search palette is the one overlay reachable from the peeked card that renders
   * a full-screen scrim, so the card yields to it. Read from the store rather than
   * sniffed off the DOM — the store is the modal's own source of truth.
   */
  const isSearchModalOpen = useSearchModalStore((s) => s.isOpen)

  const storeIsCollapsed = useSidebarStore((s) => s.isCollapsed)
  const panelFolded = useSidebarStore((s) => s.panelFolded)
  const hasHydrated = useSidebarStore((s) => s._hasHydrated)
  const syncSidebarWidth = useSidebarStore((s) => s.syncWidth)
  const toggleSidebar = useSidebarStore((s) => s.toggleCollapsed)

  const handleSidebarToggle = useCallback(() => {
    if (isMobileViewport()) {
      if (!isFullscreen) {
        setMobileNavigationPath((current) => (current === pathname ? null : pathname))
      }
      return
    }
    if (isTabletViewport()) {
      toggleTabletSidebar()
      return
    }
    toggleSidebar()
  }, [isFullscreen, pathname, toggleSidebar, toggleTabletSidebar])

  /**
   * Single source of collapse for the whole chrome, driving the rail's structure,
   * labels, and width. The server renders from the `sidebar_collapsed` cookie
   * (`initialSidebarCollapsed`) and the store seeds from the same cookie — after
   * the pre-paint script migrates any legacy `localStorage` flag — so prop and
   * store agree. The prop is used until the store hydrates (keeping the first
   * client render identical to the server), then the store takes over.
   */
  const savedCollapsed = hasHydrated ? storeIsCollapsed : initialSidebarCollapsed
  /**
   * Collapsed as the rail renders it: folded for an open resource panel, while a tablet's opened
   * sidebar is expanded.
   */
  const isCollapsed = (savedCollapsed || panelFolded) && !tabletDocked
  /** Nothing of the sidebar shows: collapsed to zero, or docked off at a tablet width. */
  const sidebarDockedOff = isTablet && !tabletSidebarOpen
  const sidebarAway = isCollapsed || sidebarDockedOff

  /**
   * The hover-peek only exists where collapsing leaves nothing behind — the macOS
   * desktop shell. The web app keeps a 51px icon rail (with its own hover flyouts),
   * and native fullscreen falls back to that same rail.
   */
  const peekEnabled =
    !isMobile && !isTablet && isCollapsed && !isFullscreen && titleBarMode === 'inset'
  const { isPeekActive, cardRef, triggerRef, onTriggerEnter, onTriggerLeave } = useSidebarPeek(
    peekEnabled,
    isSearchModalOpen
  )

  useSidebarWidth()
  useIncidentNotice()

  // Home's server render greets in the time zone this leaves in a cookie.
  useEffect(rememberTimeZone, [])

  // Remember the last non-fullscreen page so a fullscreen route's Back control
  // can return there, deterministically and for any trigger.
  useEffect(() => {
    if (pathname && !isFullscreen) setOrigin(pathname)
  }, [pathname, isFullscreen, setOrigin])

  // Re-apply the sidebar width whenever this persistent shell sees a navigation.
  // The blocking script in the document head only runs on full page loads and
  // store rehydration only fires once, so a soft navigation can leave
  // `--sidebar-width` stuck at its `0px` default — collapsing the sidebar to
  // nothing with no reachable control to bring it back. Re-syncing here recovers
  // that state. Gated on hydration so it never clobbers the persisted value with
  // store defaults during the pre-hydration window.
  useEffect(() => {
    if (hasHydrated) syncSidebarWidth()
  }, [pathname, hasHydrated, syncSidebarWidth])

  useEffect(() => {
    return getDesktopBridge()?.onCommand?.((command) => {
      if (command === 'toggle-sidebar') {
        handleSidebarToggle()
        return
      }
      // The shell's View > Search menu item mirrors the `open-search` global
      // command, so it toggles rather than opens.
      if (command === 'open-search') {
        const searchModal = useSearchModalStore.getState()
        searchModal.setOpen(!searchModal.isOpen)
      }
    })
  }, [handleSidebarToggle])

  /**
   * A layout effect, not a passive one: the seed below arms the peek, and a passive
   * effect lands after paint — long enough for a `mouseenter` on the toggle to be
   * dropped while the peek still reads disabled, with nothing to retry it until the
   * pointer leaves and returns. Everything here is a cheap synchronous read plus a
   * subscription; the bridge's `getState` stays async and blocks nothing.
   */
  useLayoutEffect(() => {
    // Seed from the attribute the pre-paint script already wrote, rather than waiting
    // for the async bridge below to resolve.
    const initial = document.documentElement.getAttribute('data-sim-desktop-title-bar')
    if (initial === 'inset' || initial === 'fullscreen') setTitleBarMode(initial)

    const windowState = getDesktopBridge()?.windowState
    if (!windowState) return

    let disposed = false
    const applyWindowState = ({ isFullScreen }: { isFullScreen: boolean }) => {
      if (!disposed) {
        const mode: DesktopTitleBarMode = isFullScreen ? 'fullscreen' : 'inset'
        applyDesktopTitleBarMode(document.documentElement, mode)
        setTitleBarMode(mode)
      }
    }
    const unsubscribe = windowState.onStateChange(applyWindowState)
    void windowState
      .getState()
      .then(applyWindowState)
      .catch(() => {})

    return () => {
      disposed = true
      unsubscribe()
    }
  }, [])

  const onChat = CHAT_PATH.test(pathname)
  const navigationFloats = !mobileNavigationOpen && !isFullscreen
  /**
   * A chat names itself in its own top bar, so even on a phone the navigation toggle overlays
   * that bar's start instead of taking a row above it, and the bar reserves its width.
   */
  const navigationOverChat = onChat && navigationFloats
  /**
   * From tablet width up, any other page wearing the shared top bar (`PAGE_HEADER_BAR`) gets the
   * same overlay, its bar reserving the toggle's start. A phone keeps the row, which names the
   * page, and so does a page without the bar.
   */
  const navigationOverTopBar = !onChat && navigationFloats && !tabletSidebarOpen
  return (
    <div
      className={cn(
        'desktop-workspace-window-frame relative flex min-h-0 flex-1 flex-col',
        tabletSidebarOpen ? 'md:flex-row' : 'lg:flex-row',
        navigationOverChat &&
          (tabletSidebarOpen
            ? 'max-md:[--mobile-navigation-reserve:3.5rem]'
            : 'max-lg:[--mobile-navigation-reserve:3.5rem]'),
        navigationOverTopBar &&
          'group/navigation-overlay md:max-lg:[--mobile-navigation-reserve:3.5rem]'
      )}
      data-sidebar-collapsed={sidebarAway || undefined}
    >
      {!isFullscreen && (
        <div
          className={cn(
            'flex shrink-0 items-center gap-1 px-2',
            tabletSidebarOpen ? 'md:hidden' : 'lg:hidden',
            // Over a chat or a top bar it takes that bar's height, so its toggle centres with the bar's.
            // Above the chat's resource panel (`z-10`), whose expanded tab row reserves this corner.
            navigationOverChat
              ? 'absolute top-0 left-0 z-20 h-12 max-md:h-11'
              : cn('bg-[var(--surface-1)]', NAVIGATION_OVER_TOP_BAR)
          )}
        >
          <Chip
            ref={navigationToggleRef}
            iconOnly
            mobileIconOnly
            leftIcon={mobileNavigationOpen ? X : PanelLeft}
            aria-label={mobileNavigationOpen ? 'Close navigation' : 'Open navigation'}
            aria-expanded={mobileNavigationOpen}
            aria-controls={navigationId}
            onClick={handleSidebarToggle}
          />
          {/* From tablet width up the page shows its own title or trail, so only a phone's bar names it. */}
          {isMobile && !mobileNavigationOpen && !onChat && <PageTitle />}
        </div>
      )}
      <div
        aria-hidden
        className={cn(
          'desktop-window-drag-region desktop-workspace-window-drag-region',
          sidebarAway ? 'h-[var(--desktop-title-bar-height)]' : 'h-2'
        )}
      />
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- delegated: closes the mobile navigation after a link or a data-closes-navigation control inside it is activated, which keyboard activation also fires as a click */}
      <div
        id={navigationId}
        ref={cardRef}
        className={cn(
          'sidebar-shell-outer shrink-0 overflow-hidden',
          SIDEBAR_NO_MOTION_CLASS,
          mobileNavigationOpen ? 'max-md:min-h-0 max-md:w-full max-md:flex-1' : 'max-md:hidden',
          tabletSidebarOpen
            ? 'md:max-lg:[--sidebar-width:var(--sidebar-expanded-width)]'
            : 'md:max-lg:hidden',
          isPeekActive ? PEEK_CARD_CHROME : isFullscreen ? 'w-0' : 'w-[var(--sidebar-width)]'
        )}
        data-collapsed={(!isMobile && isCollapsed) || undefined}
        data-peek={isPeekActive || undefined}
        aria-hidden={
          isFullscreen || (isMobile && !mobileNavigationOpen) || sidebarDockedOff || undefined
        }
        inert={isFullscreen || (isMobile && !mobileNavigationOpen) || sidebarDockedOff}
        onClick={(event) => {
          if (
            !mobileNavigationOpen ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          ) {
            return
          }
          const target =
            event.target instanceof Element
              ? event.target.closest<HTMLElement>('a[href], [data-closes-navigation]')
              : null
          // A link to another page closes the navigation by changing the pathname; a link to this
          // page, or a control that acts on it in place (New chat), has to close it here.
          const staysOnPage =
            target instanceof HTMLAnchorElement
              ? target.origin === window.location.origin && target.pathname === pathname
              : target !== null
          if (staysOnPage) setMobileNavigationPath(null)
        }}
        suppressHydrationWarning
      >
        <div
          className={cn(
            'sidebar-shell-inner h-full shrink-0 [&_.sidebar-container]:w-full!',
            isPeekActive ? 'w-[var(--sidebar-width)]' : 'w-full'
          )}
        >
          <SidebarChromeProvider
            isCollapsed={!isMobile && isCollapsed}
            isPeeking={isPeekActive}
            onToggle={handleSidebarToggle}
          >
            <SidebarSectionsContext.Provider value={initialSidebarSections}>
              {sidebar}
            </SidebarSectionsContext.Provider>
          </SidebarChromeProvider>
        </div>
      </div>
      <div
        className={cn(
          'workspace-content-shell flex min-h-0 min-w-0 flex-1 flex-col',
          mobileNavigationOpen && 'max-md:hidden'
        )}
        inert={mobileNavigationOpen}
        data-sidebar-collapsed={sidebarAway || undefined}
        /* A fullscreen route slides the sidebar away without collapsing it, so the pane
           inherits the traffic-light lane the same way a collapsed sidebar does. */
        data-content-fullscreen={isFullscreen || undefined}
      >
        <main
          className={cn(
            'min-h-0 flex-1 overflow-hidden bg-[var(--bg)] max-md:border-l-0',
            CONTENT_PANE_DIVIDER,
            !tabletSidebarOpen && 'md:max-lg:border-l-0',
            isFullscreen && 'border-l-0'
          )}
        >
          {children}
        </main>
      </div>
      {!isFullscreen && (
        /**
         * The hover region lives on this wrapper, not the button: `SidebarTooltip`
         * returns bare `children` when disabled, so suppressing the tooltip while
         * peeking swaps the element tree and remounts the button. A ref on the
         * button would go null mid-hover and retract the card; the wrapper never
         * unmounts, so it stays a stable anchor for the pointer hit-test.
         */
        <div
          ref={triggerRef}
          onMouseEnter={onTriggerEnter}
          onMouseLeave={onTriggerLeave}
          className='absolute top-[var(--desktop-title-bar-control-offset)] left-[var(--desktop-title-bar-inset-x)] z-30 hidden size-[var(--desktop-title-bar-control-size)] [-webkit-app-region:no-drag] [[data-sim-desktop-title-bar=inset]_&]:block'
        >
          <SidebarTooltip
            label={sidebarAway ? 'Expand sidebar' : 'Collapse sidebar'}
            /* Gated on `peekEnabled`, not on the card being open: hovering always
               opens the card, so a tooltip tied to visibility would flash for the
               dwell and then vanish under it. When peek is armed the card IS the
               affordance; when it isn't (expanded, or web), the tooltip behaves
               exactly as before. Stable across a hover, so no remount mid-gesture. */
            enabled={!peekEnabled}
            shortcut={formatShortcut('B')}
          >
            <button
              type='button'
              onClick={handleSidebarToggle}
              className={cn(
                'flex size-full items-center justify-center rounded-lg transition-colors hover-hover:bg-[var(--surface-hover)]',
                focusRingClass
              )}
              aria-label={sidebarAway ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              <PanelLeft className='size-[var(--desktop-title-bar-control-icon-size)] text-[var(--text-icon)]' />
            </button>
          </SidebarTooltip>
        </div>
      )}
      {!isFullscreen && <TitleBarHistoryNav />}
      <ChatPlanModal />
    </div>
  )
}
