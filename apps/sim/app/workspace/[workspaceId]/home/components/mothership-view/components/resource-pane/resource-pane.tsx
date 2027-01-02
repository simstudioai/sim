'use client'

import { type ReactNode, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { Button, cn } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { getChatResourceSelectionId } from '@/lib/mothership/resources/types'
import { PanelUrlStateProvider } from '@/lib/url-state/panel-url-state'
import { BreadcrumbTrail } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import { RESOURCE_MAX_CONTENT_GUTTER_CLASS } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  type ResourcePane,
  ResourcePaneProvider,
  useOpenInternalLink,
} from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'
import { useMothershipResources } from '@/app/workspace/[workspaceId]/home/components/mothership-resources-context'
import {
  paneDestination,
  type ResourceHistory,
  type ResourceHistoryEntry,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-pane/resource-history'
import type { MothershipResource } from '@/app/workspace/[workspaceId]/home/types'

/**
 * The history key of a tab: its selection id, which stays put when a new chat is given its id.
 * Another chat's tabs never share a stack, because the panel drops the stacks of tabs it no longer
 * shows.
 */
export function resourceHistoryKey(resource: MothershipResource) {
  return getChatResourceSelectionId(resource)
}

/** The tab's locations, oldest first; re-renders only when that tab's stack changes. */
export function useResourceHistoryEntries(
  history: ResourceHistory,
  tab: string
): readonly ResourceHistoryEntry[] {
  const getSnapshot = () => history.entries(tab)
  return useSyncExternalStore(history.subscribe, getSnapshot, getSnapshot)
}

interface ResourcePaneScopeProps {
  history: ResourceHistory
  resource: MothershipResource
  /** The panel's open tabs, so a link to a log already open activates its tab. */
  openResources: readonly MothershipResource[]
  workspaceId: string
  /** The tab's current location. */
  entry: ResourceHistoryEntry
  children: ReactNode
}

/**
 * The log tab already open for a run. A link names a log by its run while a tab the agent opened
 * may hold its storage row, so without this the link would add the same log as a second tab. Any
 * other resource's tab has one id and `addResource` finds it.
 */
function findOpenLog(
  openResources: readonly MothershipResource[],
  executionId: string
): MothershipResource | undefined {
  return openResources.find((open) => open.type === 'log' && open.executionId === executionId)
}

/**
 * Mounts the pane for the location a tab is showing: the resource's links move the tab deeper or
 * open another tab, and its query hooks read this location's own query.
 */
export function ResourcePaneScope({
  history,
  resource,
  openResources,
  workspaceId,
  entry,
  children,
}: ResourcePaneScopeProps) {
  const { addResource } = useMothershipResources()
  const openInternalLink = useOpenInternalLink()
  const openResourcesRef = useRef(openResources)
  useEffect(() => {
    openResourcesRef.current = openResources
  }, [openResources])
  const { type, id, executionId } = resource
  const tab = resourceHistoryKey(resource)
  const pane = useMemo<ResourcePane>(
    () => ({
      workspaceId,
      navigate: (href, options) => {
        const destination = paneDestination({ type, id, executionId }, workspaceId, href)
        if (destination.kind === 'leave') {
          openInternalLink(href)
          return
        }
        if (destination.kind === 'within') {
          history.navigate(tab, destination, options)
          return
        }
        const { subpath, query, ...location } = destination.location
        const opened: MothershipResource = (location.type === 'log' &&
          findOpenLog(openResourcesRef.current, location.id)) || {
          type: location.type,
          id: location.id,
          title: '',
          workspaceId: location.workspaceId,
          ...(location.type === 'log' ? { executionId: location.id } : {}),
        }
        history.navigate(resourceHistoryKey(opened), { subpath, query })
        addResource(opened)
      },
      setLocationLabel: (label) => history.setLabel(tab, entry.key, label),
      setLeaveGuard: (guard) => history.setLeaveGuard(tab, guard),
    }),
    [workspaceId, type, id, executionId, history, tab, entry.key, addResource, openInternalLink]
  )
  return (
    <ResourcePaneProvider pane={pane}>
      <PanelUrlStateProvider store={entry.urlStore}>{children}</PanelUrlStateProvider>
    </ResourcePaneProvider>
  )
}

interface ResourceLocationBarProps {
  history: ResourceHistory
  tab: string
  entries: readonly ResourceHistoryEntry[]
  /** The resource's own name, for a location that has not named itself. */
  resourceTitle: string
}

/**
 * Back and the trail of where a tab has been inside its resource, shown once it has moved past
 * the resource itself. Earlier locations are crumbs back to them.
 */
export function ResourceLocationBar({
  history,
  tab,
  entries,
  resourceTitle,
}: ResourceLocationBarProps) {
  if (entries.length < 2) return null
  const labelOf = (index: number) => entries[index].label ?? resourceTitle
  const goTo = (index: number) => history.guardLeave(tab, () => history.goTo(tab, index))
  return (
    <div
      className={cn(
        'flex h-10 shrink-0 items-center gap-1 px-4 md:px-page-inline',
        RESOURCE_MAX_CONTENT_GUTTER_CLASS
      )}
    >
      <Button
        variant='quiet'
        size='icon-sm'
        edge='start'
        aria-label='Back'
        onClick={() => goTo(entries.length - 2)}
      >
        <ArrowLeft className='size-3.5' />
      </Button>
      <BreadcrumbTrail
        breadcrumbs={entries.map((_, index) => ({
          label: labelOf(index),
          onClick: () => goTo(index),
        }))}
        leafHidden={false}
        keepLast={1}
        minFolded={1}
        className='min-w-0'
      />
    </div>
  )
}
