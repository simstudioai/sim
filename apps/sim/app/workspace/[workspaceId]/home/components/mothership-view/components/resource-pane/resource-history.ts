import { generateShortId } from '@sim/utils/id'
import { chatResourceLocation } from '@/lib/mothership/resources/location'
import { type MothershipResource, MothershipResourceType } from '@/lib/mothership/resources/types'
import {
  matchWorkspaceResourcePath,
  type WorkspaceResourceLocation,
  type WorkspaceResourceType,
} from '@/lib/resources'
import { createPanelUrlStore, type PanelUrlStore } from '@/lib/url-state/panel-url-state'

/** One place a panel tab has been: somewhere inside its resource, with that place's own query. */
export interface ResourceHistoryEntry {
  /** Unique per visit, so the content remounts when the location changes. */
  key: string
  /** Path below the resource's page; empty for the resource itself. */
  subpath: readonly string[]
  /** The location's search, page and tab, kept while the location is on the stack. */
  urlStore: PanelUrlStore
  /** What the page named this location, for the breadcrumb. */
  label?: string
}

/**
 * Where each panel tab has been, newest last. A tab is a resource: moving deeper inside it pushes
 * a location, Back or a crumb truncates to an earlier one, and the tab's first location is the
 * resource itself. In memory only: a reload or a reopened chat starts every tab at its resource.
 */
export interface ResourceHistory {
  subscribe: (listener: () => void) => () => void
  /** The tab's stack, never empty; stable until the tab's stack changes. */
  entries: (tab: string) => readonly ResourceHistoryEntry[]
  /**
   * Moves a tab to a location inside its resource: back to it if it is already on the stack
   * (its query replaced when one is given), in place of the current one for `replace`, and on
   * top otherwise.
   */
  navigate: (
    tab: string,
    location: { subpath?: readonly string[]; query?: string },
    options?: { replace?: boolean }
  ) => void
  /** Truncates a tab's stack to the entry at `index` (Back is `length - 2`). */
  goTo: (tab: string, index: number) => void
  /**
   * Lets the location a tab is showing hold a departure until it confirms (unsaved edits); returns
   * the unregister.
   */
  setLeaveGuard: (tab: string, guard: LeaveGuard) => () => void
  /** Runs `leave` once the tab's current location allows it: at once, or after it confirms. */
  guardLeave: (tab: string, leave: () => void) => void
  setLabel: (tab: string, entryKey: string, label: string) => void
  /** Drops the stacks of tabs that are no longer open, so reopening one starts at its resource. */
  retain: (tabs: ReadonlySet<string>) => void
}

/** Runs `leave` now, or later once the location confirms, or never if it is cancelled. */
export type LeaveGuard = (leave: () => void) => void

function entry(subpath: readonly string[] = [], query = ''): ResourceHistoryEntry {
  return { key: generateShortId(), subpath, urlStore: createPanelUrlStore(query) }
}

function sameSubpath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((segment, index) => segment === b[index])
}

export function createResourceHistory(): ResourceHistory {
  const stacks = new Map<string, readonly ResourceHistoryEntry[]>()
  const listeners = new Set<() => void>()
  const leaveGuards = new Map<string, LeaveGuard>()

  const set = (tab: string, stack: readonly ResourceHistoryEntry[]) => {
    stacks.set(tab, stack)
    for (const listener of listeners) listener()
  }

  const entries = (tab: string) => {
    const existing = stacks.get(tab)
    if (existing) return existing
    const created = [entry()]
    stacks.set(tab, created)
    return created
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    entries,
    navigate: (tab, { subpath = [], query }, { replace = false } = {}) => {
      const stack = entries(tab)
      const index = stack.findIndex((visited) => sameSubpath(visited.subpath, subpath))
      if (index !== -1) {
        if (query !== undefined) stack[index].urlStore.write(new URLSearchParams(query))
        if (index !== stack.length - 1) set(tab, stack.slice(0, index + 1))
        return
      }
      const next = entry(subpath, query)
      set(tab, replace ? [...stack.slice(0, -1), next] : [...stack, next])
    },
    goTo: (tab, index) => {
      const stack = entries(tab)
      if (index < 0 || index >= stack.length - 1) return
      set(tab, stack.slice(0, index + 1))
    },
    setLeaveGuard: (tab, guard) => {
      leaveGuards.set(tab, guard)
      return () => {
        if (leaveGuards.get(tab) === guard) leaveGuards.delete(tab)
      }
    },
    guardLeave: (tab, leave) => {
      const guard = leaveGuards.get(tab)
      if (guard) guard(leave)
      else leave()
    },
    setLabel: (tab, entryKey, label) => {
      const stack = stacks.get(tab)
      const index = stack?.findIndex((visited) => visited.key === entryKey) ?? -1
      if (!stack || index === -1 || stack[index].label === label) return
      set(
        tab,
        stack.map((visited, i) => (i === index ? { ...visited, label } : visited))
      )
    },
    retain: (tabs) => {
      for (const tab of stacks.keys()) if (!tabs.has(tab)) stacks.delete(tab)
      for (const tab of leaveGuards.keys()) if (!tabs.has(tab)) leaveGuards.delete(tab)
    },
  }
}

/**
 * The resources whose panel view renders a location below the resource (a knowledge base's
 * document). Any other resource's view ignores one, so a path below it is not somewhere to go.
 */
const SUBPATH_RESOURCE_TYPES: ReadonlySet<WorkspaceResourceType> = new Set(['knowledgebase'])

/** Where an href followed from inside a panel tab goes. */
type PaneDestination =
  | { kind: 'within'; subpath?: readonly string[]; query?: string }
  | { kind: 'open'; location: WorkspaceResourceLocation & { type: MothershipResourceType } }
  | { kind: 'leave' }

/**
 * Classifies an href followed from inside the tab showing `resource`: a location inside that
 * resource stays in the tab, another resource the panel can show opens its tab, and anything
 * else (a list page, settings, a skill, an integration's page) leaves the chat.
 */
export function paneDestination(
  resource: Pick<MothershipResource, 'type' | 'id' | 'executionId'>,
  workspaceId: string,
  href: string
): PaneDestination {
  const matched = matchWorkspaceResourcePath(href)
  if (!matched) return { kind: 'leave' }
  const { subpath, ...rest } = matched
  const location: WorkspaceResourceLocation =
    SUBPATH_RESOURCE_TYPES.has(rest.type) && subpath ? { ...rest, subpath } : rest
  const current = chatResourceLocation(resource, workspaceId)
  if (
    current &&
    location.workspaceId === current.workspaceId &&
    location.type === current.type &&
    location.id === current.id
  ) {
    return { kind: 'within', subpath: location.subpath, query: location.query }
  }
  if (!isPanelResourceType(location.type)) return { kind: 'leave' }
  return { kind: 'open', location: { ...location, type: location.type } }
}

/**
 * Whether a page's id is also the panel resource's id. An integration's page names its catalog
 * slug while its tab holds the block type, so its page opens outside the panel.
 */
function isPanelResourceType(
  type: WorkspaceResourceType
): type is Extract<WorkspaceResourceType, MothershipResourceType> {
  return type !== 'integration' && Object.hasOwn(MothershipResourceType, type)
}
