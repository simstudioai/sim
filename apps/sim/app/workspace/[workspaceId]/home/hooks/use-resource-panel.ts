'use client'

import {
  type Dispatch,
  type KeyboardEvent,
  type PointerEvent,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useQueryState, useQueryStates } from 'nuqs'
import {
  getChatResourceSelectionId,
  type MothershipResource,
} from '@/lib/mothership/resources/types'
import {
  type ResourceEventOptions,
  shouldActivateResourceEvent,
  type useChat,
} from '@/app/workspace/[workspaceId]/home/hooks/use-chat'
import { useMothershipResize } from '@/app/workspace/[workspaceId]/home/hooks/use-mothership-resize'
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
import { MOTHERSHIP_WIDTH } from '@/stores/constants'

/** Narrowest chat area that holds the conversation and the panel at their own minimum widths. */
const SIDE_BY_SIDE_MIN_WIDTH = MOTHERSHIP_WIDTH.CHAT_MIN + MOTHERSHIP_WIDTH.MIN

/** URL selection and event attention are installed before the chat starts streaming. */
export function useResourcePanelController() {
  const isCompactLayout = useIsMobile()
  /**
   * URL is the single source of truth for the selected resource. `Home` renders
   * client-side, so nuqs reads `?resource=` from the URL on mount — the same
   * value the page previously threaded through `initialResourceId` — and writes
   * it back with `history: 'replace'`, the previous behavior, minus the banned
   * `window.history.replaceState` param-mutation effect. The page wraps `Home`
   * in Suspense for the `useSearchParams` requirement.
   */
  const [activeResourceParam, setResourceParam] = useQueryState(resourceParam.key, {
    ...resourceParam.parser,
    ...resourceUrlKeys,
  })
  const [, setTableParams] = useQueryStates(tableDetailParsers, tableDetailUrlKeys)
  const activeResourceParamRef = useRef(activeResourceParam)
  activeResourceParamRef.current = activeResourceParam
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
  const [skipResourceTransition, setSkipResourceTransition] = useState(false)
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
  const chatAreaRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) return
    const measure = () => {
      const fits = element.getBoundingClientRect().width >= SIDE_BY_SIDE_MIN_WIDTH
      panelFitsRef.current = fits
      setPanelFits(fits)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const presentResourceEvent = useCallback(
    (resourceId: string, options: ResourceEventOptions | undefined, mayOpen: boolean) => {
      const activeResourceId = effectiveActiveResourceIdRef.current
      const presentation = resolveResourceEventPresentation({
        activeResourceId,
        activationRequested: shouldActivateResourceEvent(activeResourceId, resourceId, options),
        panelCollapseOwnedByUser: resourceCollapseOwnedByUser,
        panelCollapsed: isResourceCollapsedRef.current,
        resourceId,
        selectionOwnedByUser: resourceSelectionOwnedByUserRef.current,
      })

      const keepChatVisible = isResourceCollapsedRef.current && (isMobileViewport() || !mayOpen)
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
      if (presentation.activateResource && options?.tableViewId) {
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

  /** Agent activity opens the panel only where it fits; a narrower chat marks the toggle instead. */
  const handleResourceEvent = useCallback(
    (resourceId: string, options?: ResourceEventOptions) =>
      presentResourceEvent(resourceId, options, panelFitsRef.current),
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
    skipResourceTransition,
    setSkipResourceTransition,
    resourceActivityIds,
    setResourceActivityIds,
    isResourceCollapsedRef,
    resourceCollapseOwnedByUser,
    setResourceCollapseOwnedByUser,
    resourceSelectionOwnedByUserRef,
    effectiveActiveResourceIdRef,
    panelFits,
    chatAreaRef,
    onResourceEvent: handleResourceEvent,
    onDesktopTabEvent: handleDesktopTabEvent,
  }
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
  userId?: string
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
    setSkipResourceTransition,
    setResourceActivityIds,
    isResourceCollapsedRef,
    resourceCollapseOwnedByUser,
    setResourceCollapseOwnedByUser,
    resourceSelectionOwnedByUserRef,
    effectiveActiveResourceIdRef,
    panelFits,
    onDesktopTabEvent,
  } = controller
  const { mothershipRef, handleResizePointerDown, handleResizeKeyDown, handleResizeFocus } =
    useMothershipResize(desktopScopeId, { userId, collapsed: isResourceCollapsed })
  effectiveActiveResourceIdRef.current = activeResourceId
  const resourceAttentionChatIdRef = useRef(resolvedChatId)

  const collapseResource = useCallback(() => {
    setResourceCollapseOwnedByUser(true)
    resourceSelectionOwnedByUserRef.current = true
    setResourceCollapsed(true)
  }, [setResourceCollapsed, setResourceCollapseOwnedByUser])

  const clearResourceActivity = useCallback((resourceId: string) => {
    setResourceActivityIds((current) => {
      if (!current.has(resourceId)) return current
      const next = new Set(current)
      next.delete(resourceId)
      return next
    })
  }, [])

  const expandResource = () => {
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
  }

  const addResourceFromUser = useCallback(
    (resource: MothershipResource) => {
      resourceSelectionOwnedByUserRef.current = true
      addResource(resource)
      showResourceFromUser(getChatResourceSelectionId(resource))
    },
    [addResource, showResourceFromUser]
  )

  const handleResourceResizePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      resourceSelectionOwnedByUserRef.current = true
      handleResizePointerDown(event)
    },
    [handleResizePointerDown]
  )

  const handleResourceResizeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      handleResizeKeyDown(event)
      if (event.defaultPrevented) resourceSelectionOwnedByUserRef.current = true
    },
    [handleResizeKeyDown]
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
      setResourceCollapseOwnedByUser(false)
      resourceSelectionOwnedByUserRef.current = false
      setResourceActivityIds(new Set())
    }
  }, [resolvedChatId, setResourceCollapsed, setResourceCollapseOwnedByUser])

  useEffect(() => {
    if (
      isCompactLayout ||
      isMobileViewport() ||
      !(resources.length > 0 && isResourceCollapsedRef.current) ||
      resourceCollapseOwnedByUser
    ) {
      return
    }
    const shownResourceId = effectiveActiveResourceIdRef.current
    if (!panelFits) {
      /** A link or reload that names a resource marks the toggle where the panel does not fit. */
      if (shownResourceId) {
        setResourceActivityIds((current) =>
          current.has(shownResourceId) ? current : new Set(current).add(shownResourceId)
        )
      }
      return
    }
    setResourceCollapsed(false)
    if (shownResourceId) clearResourceActivity(shownResourceId)
    setSkipResourceTransition(true)
    const id = requestAnimationFrame(() => setSkipResourceTransition(false))
    return () => cancelAnimationFrame(id)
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
    }
  }, [resources, setResourceCollapsed])

  useEffect(() => {
    const resourceIds = new Set(resources.map(getChatResourceSelectionId))
    setResourceActivityIds((current) => {
      const next = new Set([...current].filter((id) => resourceIds.has(id)))
      return next.size === current.size ? current : next
    })
  }, [resources])

  return {
    ...controller,
    initialScrollBlocked:
      resources.length > 0 &&
      !resourceCollapseOwnedByUser &&
      !isCompactLayout &&
      panelFits &&
      isResourceCollapsed,
    desktopTabResourceOptions,
    mothershipRef,
    collapseResource,
    expandResource,
    selectResourceFromUser,
    addResourceFromUser,
    handleResourceResizePointerDown,
    handleResourceResizeKeyDown,
    handleResourceResizeFocus: handleResizeFocus,
    handleResourceInteraction,
    prepareResourceViewForAgentTurn,
  }
}
