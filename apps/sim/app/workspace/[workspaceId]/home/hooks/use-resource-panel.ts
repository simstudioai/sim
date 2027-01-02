'use client'

import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useQueryState, useQueryStates } from 'nuqs'
import { MOTHERSHIP_ADD_CONTEXT_EVENT } from '@/lib/mothership/events'
import {
  getChatResourceSelectionId,
  type MothershipResource,
} from '@/lib/mothership/resources/types'
import { CHAT_PANEL_SIDE_MIN_WIDTH } from '@/app/workspace/[workspaceId]/home/components/chat-panel-layout'
import {
  type ResourceEventOptions,
  shouldActivateResourceEvent,
  type useChat,
} from '@/app/workspace/[workspaceId]/home/hooks/use-chat'
import {
  resolveResourceEventPresentation,
  resolveResourceSelectionUpdate,
} from '@/app/workspace/[workspaceId]/home/resource-view-policy'
import { resourceParam, resourceUrlKeys } from '@/app/workspace/[workspaceId]/home/search-params'
import {
  tableDetailParsers,
  tableDetailUrlKeys,
} from '@/app/workspace/[workspaceId]/tables/[tableId]/search-params'
import { isMobileViewport, useIsMobile } from '@/hooks/use-is-mobile'
import { getSidebarFoldWidth, useSidebarStore } from '@/stores/sidebar/store'

/** Narrowest chat area that still holds a readable conversation and resource side by side. */
const SIDE_BY_SIDE_MIN_WIDTH = 2 * CHAT_PANEL_SIDE_MIN_WIDTH

interface ResourcePanelControllerOptions {
  /**
   * Whether this panel's selection lives in `?resource=`. A conversation mounted out of view
   * (organization Home keeps Agent and Assistant both mounted) keeps its selection in memory, so
   * it never reads or rewrites the visible conversation's URL; it hands its selection to the URL
   * when it comes back into view.
   */
  ownsUrl?: boolean
}

/** URL selection and event attention are installed before the chat starts streaming. */
export function useResourcePanelController({
  ownsUrl = true,
}: ResourcePanelControllerOptions = {}) {
  const isCompactLayout = useIsMobile()
  /**
   * URL is the single source of truth for the selected resource. `Home` renders
   * client-side, so nuqs reads `?resource=` from the URL on mount — the same
   * value the page previously threaded through `initialResourceId` — and writes
   * it back with `history: 'replace'`, the previous behavior, minus the banned
   * `window.history.replaceState` param-mutation effect. The page wraps `Home`
   * in Suspense for the `useSearchParams` requirement.
   */
  const [urlResourceParam, setResourceParam] = useQueryState(resourceParam.key, {
    ...resourceParam.parser,
    ...resourceUrlKeys,
  })
  const [, setTableParams] = useQueryStates(tableDetailParsers, tableDetailUrlKeys)
  const [localResourceParam, setLocalResourceParam] = useState(ownsUrl ? urlResourceParam : null)
  /**
   * Out of view, keep the URL's selection; back in view, put this panel's selection in the URL.
   * Until that write lands the URL still holds the other conversation's resource, so the panel
   * keeps showing its own.
   */
  const [ownedUrl, setOwnedUrl] = useState(ownsUrl)
  const [handOffPending, setHandOffPending] = useState(false)
  if (ownedUrl !== ownsUrl) {
    setOwnedUrl(ownsUrl)
    setHandOffPending(ownsUrl)
    if (!ownsUrl) setLocalResourceParam(urlResourceParam)
  }
  const readsUrl = ownsUrl && !handOffPending
  const activeResourceParam = readsUrl ? urlResourceParam : localResourceParam
  const activeResourceParamRef = useRef(activeResourceParam)
  const readsUrlRef = useRef(readsUrl)
  useLayoutEffect(() => {
    activeResourceParamRef.current = activeResourceParam
    readsUrlRef.current = readsUrl
  })
  useEffect(() => {
    if (!handOffPending) return
    void setResourceParam(localResourceParam)
    setHandOffPending(false)
  }, [handOffPending, localResourceParam, setResourceParam])
  /**
   * Strips any leftover URL fragment on selection change, preserving the old
   * effect's `url.hash = ''` (the only hash usage on this surface) without a
   * separate effect-sync mirror. This rewrites the fragment only — it never
   * mutates a query param via the History API.
   *
   * Order matters: the fragment is stripped synchronously BEFORE the nuqs write,
   * because nuqs re-appends `location.hash` on its (deferred) flush — clearing the
   * hash first ensures the param write doesn't carry the stale fragment back.
   */
  const setActiveResourceUrl = useCallback<Dispatch<SetStateAction<string | null>>>(
    (action) => {
      const nextResourceId = resolveResourceSelectionUpdate(activeResourceParamRef.current, action)
      activeResourceParamRef.current = nextResourceId
      if (!readsUrlRef.current) {
        setLocalResourceParam(nextResourceId)
        return
      }
      if (typeof window !== 'undefined' && window.location.hash) {
        const { pathname, search } = window.location
        window.history.replaceState(window.history.state, '', `${pathname}${search}`)
      }
      void setResourceParam(nextResourceId)
    },
    [setResourceParam]
  )
  /**
   * Controlled binding handed to `useChat` so the URL is the sole owner of the
   * selection with no dual source.
   */
  const activeResourceState = useMemo<[string | null, Dispatch<SetStateAction<string | null>>]>(
    () => [activeResourceParam, setActiveResourceUrl],
    [activeResourceParam, setActiveResourceUrl]
  )
  const effectiveActiveResourceIdRef = useRef<string | null>(null)
  const [isResourceCollapsed, setIsResourceCollapsedState] = useState(true)
  const [resourceActivityIds, setResourceActivityIds] = useState<Set<string>>(new Set())
  const isResourceCollapsedRef = useRef(isResourceCollapsed)
  const setResourceCollapsed = useCallback((collapsed: boolean) => {
    isResourceCollapsedRef.current = collapsed
    setIsResourceCollapsedState(collapsed)
  }, [])
  const [resourceCollapseOwnedByUser, setResourceCollapseOwnedByUser] = useState(false)
  const resourceSelectionOwnedByUserRef = useRef(false)
  /** Whether the chat area has room for the panel beside the conversation; re-measured as it resizes. */
  const [panelFits, setPanelFits] = useState(true)
  const panelFitsRef = useRef(panelFits)
  const chatAreaWidthRef = useRef(0)
  const chatAreaRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) return
    const measure = () => {
      const width = element.getBoundingClientRect().width
      const fits = width >= SIDE_BY_SIDE_MIN_WIDTH
      chatAreaWidthRef.current = width
      panelFitsRef.current = fits
      setPanelFits(fits)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  /**
   * An open panel in a chat too narrow for the split, which folding the sidebar to its rail would
   * make room for, folds it until the panel closes: on opening, and when the window narrows while
   * the panel is open. The fold never touches the saved preference, and a sidebar the user reopens
   * stays open until the panel closes.
   */
  const sidebarFoldedRef = useRef(false)
  const panelOpenOnScreen = !isResourceCollapsed && ownsUrl && !isCompactLayout
  useLayoutEffect(() => {
    if (!panelOpenOnScreen) return
    return () => {
      if (!sidebarFoldedRef.current) return
      sidebarFoldedRef.current = false
      useSidebarStore.getState().setPanelFolded(false)
    }
  }, [panelOpenOnScreen])
  useLayoutEffect(() => {
    if (!panelOpenOnScreen || panelFits || sidebarFoldedRef.current) return
    if (chatAreaWidthRef.current + getSidebarFoldWidth() < SIDE_BY_SIDE_MIN_WIDTH) return
    sidebarFoldedRef.current = true
    useSidebarStore.getState().setPanelFolded(true)
  }, [panelOpenOnScreen, panelFits])

  /**
   * Reveals, activates or marks a resource the agent touched. `opensWhenNarrow` lets the panel open
   * over a chat too narrow to sit beside it; on a phone a closed panel only ever marks its opener.
   */
  const presentResourceEvent = useCallback(
    (resourceId: string, options: ResourceEventOptions | undefined, opensWhenNarrow: boolean) => {
      const activeResourceId = effectiveActiveResourceIdRef.current
      const presentation = resolveResourceEventPresentation({
        activeResourceId,
        activationRequested: shouldActivateResourceEvent(activeResourceId, resourceId, options),
        panelCollapseOwnedByUser: resourceCollapseOwnedByUser,
        panelCollapsed: isResourceCollapsedRef.current,
        resourceId,
        selectionOwnedByUser: resourceSelectionOwnedByUserRef.current,
      })

      const keepChatVisible =
        isResourceCollapsedRef.current &&
        (isMobileViewport() || (!opensWhenNarrow && !panelFitsRef.current))
      if (presentation.revealPanel && !keepChatVisible) setResourceCollapsed(false)
      if (presentation.markActivity || keepChatVisible) {
        setResourceActivityIds((current) => new Set(current).add(resourceId))
        if (presentation.markActivity) return
      } else {
        setResourceActivityIds((current) => {
          if (!current.has(resourceId)) return current
          const next = new Set(current)
          next.delete(resourceId)
          return next
        })
      }
      if (presentation.activateResource && options?.tableViewId && readsUrlRef.current) {
        /** A live view request replaces the host URL's previous table selection. */
        void setTableParams({ view: options.tableViewId, sort: null, dir: null })
      }
      if (presentation.activateResource && activeResourceId !== resourceId) {
        activeResourceParamRef.current = resourceId
        setActiveResourceUrl(resourceId)
      }
    },
    [resourceCollapseOwnedByUser, setActiveResourceUrl, setResourceCollapsed, setTableParams]
  )

  /** Agent activity opens the panel only where it fits; a narrower chat marks the opener instead. */
  const handleResourceEvent = useCallback(
    (resourceId: string, options?: ResourceEventOptions) =>
      presentResourceEvent(resourceId, options, false),
    [presentResourceEvent]
  )

  /** A live page or shell may need the user, such as to sign in, so it opens at any desktop width. */
  const handleDesktopTabEvent = useCallback(
    (resourceId: string, options?: ResourceEventOptions) =>
      presentResourceEvent(resourceId, options, true),
    [presentResourceEvent]
  )

  return {
    isCompactLayout,
    activeResourceParam,
    activeResourceParamRef,
    activeResourceState,
    setActiveResourceUrl,
    isResourceCollapsed,
    setResourceCollapsed,
    resourceActivityIds,
    setResourceActivityIds,
    isResourceCollapsedRef,
    resourceCollapseOwnedByUser,
    setResourceCollapseOwnedByUser,
    resourceSelectionOwnedByUserRef,
    effectiveActiveResourceIdRef,
    panelFits,
    panelFitsRef,
    chatAreaRef,
    /** Whether this conversation is the one on screen (a hidden mode's panel is not). */
    ownsUrl,
    onResourceEvent: handleResourceEvent,
    onDesktopTabEvent: handleDesktopTabEvent,
  }
}

interface ChatResourcePanelOptions {
  /**
   * This chat's composer takes the context other surfaces add to chat (Ask about this page, Add to
   * chat), so adding some brings the conversation back into view beside the panel.
   */
  receivesAddedContext?: boolean
}

/** Binds panel interactions to this chat without duplicating its resource state. */
export function useChatResourcePanel(
  chat: Pick<
    ReturnType<typeof useChat>,
    | 'desktopScopeId'
    | 'activeResourceId'
    | 'resolvedChatId'
    | 'resources'
    | 'addResource'
    | 'removeResource'
    | 'setActiveResourceId'
  >,
  controller: ReturnType<typeof useResourcePanelController>,
  { receivesAddedContext = false }: ChatResourcePanelOptions = {}
) {
  const {
    desktopScopeId,
    activeResourceId,
    resolvedChatId,
    resources,
    addResource,
    removeResource,
    setActiveResourceId,
  } = chat
  const {
    isCompactLayout,
    activeResourceParam,
    activeResourceParamRef,
    isResourceCollapsed,
    setResourceCollapsed,
    resourceActivityIds,
    setResourceActivityIds,
    isResourceCollapsedRef,
    resourceCollapseOwnedByUser,
    setResourceCollapseOwnedByUser,
    resourceSelectionOwnedByUserRef,
    effectiveActiveResourceIdRef,
    panelFits,
    panelFitsRef,
    chatAreaRef,
    onDesktopTabEvent,
  } = controller
  /** Whether the open panel takes the whole chat area; every open starts beside the chat. */
  const [isFullscreen, setFullscreen] = useState(false)
  effectiveActiveResourceIdRef.current = activeResourceId
  const resourceAttentionChatIdRef = useRef(resolvedChatId)

  const closePanel = useCallback(() => {
    setResourceCollapseOwnedByUser(true)
    resourceSelectionOwnedByUserRef.current = true
    setResourceCollapsed(true)
    setFullscreen(false)
  }, [setResourceCollapsed, setResourceCollapseOwnedByUser])

  useEffect(() => {
    if (!receivesAddedContext) return
    // Listens without claiming the event: the composer claims it.
    const showConversation = () => {
      if (isResourceCollapsedRef.current) return
      if (panelFitsRef.current && !isMobileViewport()) setFullscreen(false)
      else closePanel()
    }
    window.addEventListener(MOTHERSHIP_ADD_CONTEXT_EVENT, showConversation)
    return () => window.removeEventListener(MOTHERSHIP_ADD_CONTEXT_EVENT, showConversation)
  }, [receivesAddedContext, closePanel])

  const togglePanelFullscreen = useCallback(() => {
    resourceSelectionOwnedByUserRef.current = true
    setFullscreen((fullscreen) => !fullscreen)
  }, [])

  const clearResourceActivity = useCallback((resourceId: string) => {
    setResourceActivityIds((current) => {
      if (!current.has(resourceId)) return current
      const next = new Set(current)
      next.delete(resourceId)
      return next
    })
  }, [])

  const openPanel = () => {
    setResourceCollapseOwnedByUser(false)
    resourceSelectionOwnedByUserRef.current = true
    const activeResourceId = effectiveActiveResourceIdRef.current
    if (activeResourceId) clearResourceActivity(activeResourceId)
    setResourceCollapsed(false)
  }

  const selectResourceFromUser = useCallback(
    (resourceId: string) => {
      resourceSelectionOwnedByUserRef.current = true
      clearResourceActivity(resourceId)
      if (effectiveActiveResourceIdRef.current === resourceId) return
      effectiveActiveResourceIdRef.current = resourceId
      activeResourceParamRef.current = resourceId
      setActiveResourceId(resourceId)
    },
    [setActiveResourceId, clearResourceActivity]
  )

  /** Shows a resource the user asked for by name, wherever the panel was. */
  const showResourceFromUser = useCallback(
    (resourceId: string) => {
      setResourceCollapseOwnedByUser(false)
      selectResourceFromUser(resourceId)
      setResourceCollapsed(false)
    },
    [selectResourceFromUser, setResourceCollapsed, setResourceCollapseOwnedByUser]
  )

  const desktopTabResourceOptions = {
    scopeId: desktopScopeId,
    resources,
    activeResourceId,
    selectedResourceId: activeResourceParam,
    addResource,
    removeResource,
    selectResource: selectResourceFromUser,
    showResource: showResourceFromUser,
    onResourceEvent: onDesktopTabEvent,
    receivesLinks: controller.ownsUrl,
  }

  const addResourceFromUser = useCallback(
    (resource: MothershipResource) => {
      resourceSelectionOwnedByUserRef.current = true
      addResource(resource)
      showResourceFromUser(getChatResourceSelectionId(resource))
    },
    [addResource, showResourceFromUser]
  )

  /**
   * A resource added from the composer (+ Add resources, a mention). Where the panel would cover
   * the chat, it marks the opener instead, as the agent's resource events do, so the person keeps
   * typing; beside the chat it opens as any other resource the user asks for.
   */
  const addResourceFromComposer = useCallback(
    (resource: MothershipResource) => {
      const keepChatVisible =
        isResourceCollapsedRef.current && (isMobileViewport() || !panelFitsRef.current)
      if (!keepChatVisible) {
        addResourceFromUser(resource)
        return
      }
      const resourceId = getChatResourceSelectionId(resource)
      resourceSelectionOwnedByUserRef.current = true
      addResource(resource)
      selectResourceFromUser(resourceId)
      setResourceActivityIds((current) => new Set(current).add(resourceId))
    },
    [addResource, addResourceFromUser, selectResourceFromUser]
  )

  const handleResourceInteraction = useCallback(() => {
    resourceSelectionOwnedByUserRef.current = true
  }, [])

  const prepareResourceViewForAgentTurn = useCallback(() => {
    resourceSelectionOwnedByUserRef.current = false
    setResourceActivityIds(new Set())
  }, [])

  useEffect(() => {
    const previousChatId = resourceAttentionChatIdRef.current
    resourceAttentionChatIdRef.current = resolvedChatId
    if (!resolvedChatId) {
      setResourceCollapsed(true)
    }
    if (!resolvedChatId || (previousChatId && previousChatId !== resolvedChatId)) {
      setFullscreen(false)
      setResourceCollapseOwnedByUser(false)
      resourceSelectionOwnedByUserRef.current = false
      setResourceActivityIds(new Set())
    }
  }, [resolvedChatId, setResourceCollapsed, setResourceCollapseOwnedByUser])

  useEffect(() => {
    // The ref is measured while the chat area mounts, before this first runs, so a chat that opens
    // with its resources already loaded is judged by its real width; the state re-runs it on resize.
    if (
      isCompactLayout ||
      isMobileViewport() ||
      !panelFits ||
      !panelFitsRef.current ||
      !(resources.length > 0 && isResourceCollapsedRef.current) ||
      resourceCollapseOwnedByUser
    ) {
      return
    }
    setResourceCollapsed(false)
    if (effectiveActiveResourceIdRef.current) {
      clearResourceActivity(effectiveActiveResourceIdRef.current)
    }
  }, [
    isCompactLayout,
    panelFits,
    resources,
    resourceCollapseOwnedByUser,
    clearResourceActivity,
    setResourceCollapsed,
  ])

  useEffect(() => {
    if (resources.length === 0 && !isResourceCollapsedRef.current) {
      setResourceCollapsed(true)
      setFullscreen(false)
    }
  }, [resources, setResourceCollapsed])

  useEffect(() => {
    const resourceIds = new Set(resources.map(getChatResourceSelectionId))
    setResourceActivityIds((current) => {
      const next = new Set([...current].filter((id) => resourceIds.has(id)))
      return next.size === current.size ? current : next
    })
  }, [resources])

  /** A phone, or a chat area too narrow for the split: the open panel covers the conversation. */
  const coversChat = isCompactLayout || !panelFits

  return {
    chatAreaRef,
    isResourceCollapsed,
    resourceActivityIds,
    initialScrollBlocked:
      resources.length > 0 &&
      !resourceCollapseOwnedByUser &&
      !isCompactLayout &&
      panelFits &&
      isResourceCollapsed,
    desktopTabResourceOptions,
    isPanelFullscreen: !isResourceCollapsed && (isFullscreen || coversChat),
    togglePanelFullscreen: coversChat ? undefined : togglePanelFullscreen,
    closePanel,
    openPanel,
    selectResourceFromUser,
    addResourceFromUser,
    addResourceFromComposer,
    handleResourceInteraction,
    prepareResourceViewForAgentTurn,
  }
}
