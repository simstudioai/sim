'use client'

import {
  type AnchorHTMLAttributes,
  createContext,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from 'react'
import Link, { type LinkProps } from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { prefersInPlaceNavigation } from '@/lib/desktop'
import { type WorkspaceResourceLocation, workspaceResourcePath } from '@/lib/resources'
import { useHydrated } from '@/hooks/use-hydrated'

/**
 * A resource shown inside a containing pane (the chat's resource panel) rather than on its own
 * route. Pages inside it navigate through the hooks below, never `next/navigation` directly, so a
 * click deeper into the resource stays in the pane's tab, a link to another resource opens that
 * resource's tab, and only a destination with no pane view leaves the chat.
 */
export interface ResourcePane {
  /** The workspace the resource belongs to, which the route may not name (organization chat). */
  workspaceId: string
  /** Follows an in-app href from inside the pane. */
  navigate: (href: string, options?: { replace?: boolean }) => void
  /** Names the pane's current location for its breadcrumb. */
  setLocationLabel: (label: string) => void
  /**
   * Holds the pane's own Back and trail, and closing or switching away from its tab, while the
   * location has unsaved work: `guard` runs the departure now or once the person confirms. Returns
   * the unregister.
   */
  setLeaveGuard: (guard: (leave: () => void) => void) => () => void
}

const ResourcePaneContext = createContext<ResourcePane | null>(null)

interface ResourcePaneProviderProps {
  /** Memoized by the pane: every navigation hook below depends on its identity. */
  pane: ResourcePane
  children: ReactNode
}

/** Mounts a pane around one resource location. */
export function ResourcePaneProvider({ pane, children }: ResourcePaneProviderProps) {
  return <ResourcePaneContext.Provider value={pane}>{children}</ResourcePaneContext.Provider>
}

/** Whether this resource renders inside a pane rather than on its own route. */
export function useInResourcePane(): boolean {
  return useContext(ResourcePaneContext) !== null
}

/**
 * Opens an internal app link the way the host expects: a new browser tab on the web, and the
 * current view in the desktop app, whose shell would otherwise turn the same-origin `window.open`
 * into a second Sim window. This is how a pane leaves the chat.
 */
export function useOpenInternalLink() {
  const router = useRouter()
  return useCallback(
    (href: string) => {
      if (prefersInPlaceNavigation()) {
        router.push(href)
        return
      }
      window.open(href, '_blank', 'noopener,noreferrer')
    },
    [router]
  )
}

/**
 * The `target` of a link that leaves the chat for a page: a new browser tab on the web, and in
 * place in the desktop app, matching {@link useOpenInternalLink}. Server HTML and hydration render
 * the web target, so the desktop bridge is read only once hydrated, without a mismatch.
 */
export function useInternalLinkTarget(): '_blank' | undefined {
  return useHydrated() && prefersInPlaceNavigation() ? undefined : '_blank'
}

/**
 * An explicit "Open in new tab" command: always a new browser tab, in a pane or on a page. The one
 * way pane-rendered code opens a workspace path outside the pane on purpose.
 */
export function openInNewTab(href: string) {
  window.open(href, '_blank', 'noopener,noreferrer')
}

/**
 * The router a resource page navigates with: the route on its own page, and the containing pane
 * inside one, so the same `push` moves deeper within the pane's tab or opens another resource's.
 */
export function useResourceRouter() {
  const router = useRouter()
  const pane = useContext(ResourcePaneContext)
  const push = useCallback(
    (href: string) => {
      if (pane) pane.navigate(href)
      else router.push(href)
    },
    [pane, router]
  )
  const replace = useCallback(
    (href: string) => {
      if (pane) pane.navigate(href, { replace: true })
      else router.replace(href)
    },
    [pane, router]
  )
  return useMemo(() => ({ ...router, push, replace }), [router, push, replace])
}

/**
 * Opens another resource from a link beside the current one (a folder's workflow, a cell's table,
 * a run's workflow): its tab inside a pane, and on a full page as {@link useOpenInternalLink} does
 * (a new browser tab on the web, in place in the desktop app).
 */
export function useOpenResource() {
  const pane = useContext(ResourcePaneContext)
  const openInternalLink = useOpenInternalLink()
  return useCallback(
    (location: WorkspaceResourceLocation) => {
      const href = workspaceResourcePath(location)
      if (pane) pane.navigate(href)
      else openInternalLink(href)
    },
    [pane, openInternalLink]
  )
}

/**
 * Whether {@link useOpenResource} and a {@link ResourceLink} leave for a new browser tab here: on a
 * full page on the web, not in a pane (a tab beside the chat) or the desktop app (in place). For
 * the "in new tab" in a control's name.
 */
export function useOpensResourceInNewTab(): boolean {
  const inPane = useInResourcePane()
  return useInternalLinkTarget() === '_blank' && !inPane
}

/**
 * The route parameters a resource is scoped by. Inside a pane the route belongs to the chat, not
 * the resource (an organization chat names no workspace), so the pane's workspace stands in.
 */
export function useResourceOwner(): { workspaceId?: string; organizationId?: string } {
  const pane = useContext(ResourcePaneContext)
  const params = useParams<{ workspaceId?: string; organizationId?: string }>()
  if (pane) return { workspaceId: pane.workspaceId }
  return { workspaceId: params.workspaceId, organizationId: params.organizationId }
}

/** The workspace a resource belongs to: the pane's inside one, the route's on its own page. */
export function useResourceWorkspaceId(): string {
  return useResourceOwner().workspaceId ?? ''
}

/**
 * Names the current location in the pane's breadcrumb once it is known; does nothing on a full
 * page. The name stays with the location, so Back and the trail still show it.
 */
export function useResourceLocationLabel(label: string | undefined) {
  const pane = useContext(ResourcePaneContext)
  useEffect(() => {
    if (pane && label) pane.setLocationLabel(label)
  }, [pane, label])
}

/**
 * Routes the containing pane's Back and trail, and closing or switching away from its tab, through
 * `guard`, the same check the page's own crumbs use, so leaving a location with unsaved edits asks
 * first; does nothing on a full page.
 */
export function useResourceLeaveGuard(guard: (leave: () => void) => void) {
  const pane = useContext(ResourcePaneContext)
  const guardRef = useRef(guard)
  useEffect(() => {
    guardRef.current = guard
  }, [guard])
  useEffect(() => {
    if (!pane) return
    return pane.setLeaveGuard((leave) => guardRef.current(leave))
  }, [pane])
}

type ResourceLinkBehavior = Pick<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  'onClick' | 'target' | 'rel'
> & { href: string }

/**
 * The props that keep any link to a workspace path (a `ResourceLink`, an emcn `ChipLink`) a real
 * link on a page and in a pane alike. Inside a pane a plain click goes through the pane, so it
 * opens the resource's tab, or leaves the chat for a page with no pane view, instead of replacing
 * the chat; modified clicks stay native.
 */
export function useResourceLinkProps({ href, onClick, target, rel }: ResourceLinkBehavior) {
  const pane = useContext(ResourcePaneContext)
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (!pane || event.defaultPrevented || event.button !== 0) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    pane.navigate(href)
  }
  return {
    href,
    target: pane ? undefined : target,
    rel: pane ? undefined : rel,
    onClick: handleClick,
  }
}

interface ResourceLinkProps
  extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>, Pick<LinkProps, 'prefetch'> {
  href: string
}

/** A next/link to a workspace path that follows {@link useResourceLinkProps}. */
export function ResourceLink({ href, onClick, target, rel, ...props }: ResourceLinkProps) {
  const linkProps = useResourceLinkProps({ href, onClick, target, rel })
  return <Link {...props} {...linkProps} />
}
