import {
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  TabStrip,
  type TabStripDragContext,
  type TabStripItem,
  tabStripItemSelector,
  type TabStripSelectionSource,
  toast,
} from '@sim/emcn'
import type { TerminalTabState } from '@sim/terminal-protocol'
import { RESOURCE_HEADER_CLASSES } from '@/components/home/resource-header'
import { requestBrowserOmniboxFocus } from '@/lib/browser-agent/omnibox-focus'
import { browserTabTitle } from '@/lib/browser-agent/tab-label'
import {
  openBrowserTab,
  reorderBrowserTab,
  sendBrowserPanelAction,
} from '@/lib/browser-agent/transport'
import { SIM_RESOURCE_DRAG_TYPE, SIM_RESOURCES_DRAG_TYPE } from '@/lib/mothership/resource-types'
import { getChatResourceSelectionId } from '@/lib/mothership/resources/types'
import { requestTerminalFocus } from '@/lib/terminal/focus'
import { terminalIdFromResourceId, terminalResourceId } from '@/lib/terminal/resource-id'
import { terminalTabTitle, terminalTooltip } from '@/lib/terminal/tab-label'
import { closeTerminal, openTerminalTab, reorderTerminal } from '@/lib/terminal/transport'
import { useMothershipResources } from '@/app/workspace/[workspaceId]/home/components/mothership-resources-context'
import { AddResourceDropdown } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/add-resource-dropdown'
import { useTerminalCloseConfirmation } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/terminal-session/use-terminal-close-confirmation'
import { getResourceConfig } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-registry'
import type {
  MothershipResource,
  MothershipResourceType,
} from '@/app/workspace/[workspaceId]/home/types'
import { useFolders } from '@/hooks/queries/folders'
import { useKnowledgeBasesQuery } from '@/hooks/queries/kb/knowledge'
import { useTablesList } from '@/hooks/queries/tables'
import { useOwnerWorkflowLists, useWorkflows } from '@/hooks/queries/workflows'
import { useWorkspaceFileFolders } from '@/hooks/queries/workspace-file-folders'
import { useWorkspaceFileLookups } from '@/hooks/queries/workspace-files'
import { useSettledTerminalCommands } from '@/hooks/use-settled-terminal-commands'
import { useBrowserSessionStore } from '@/stores/browser-session/store'
import { useCopilotTerminalStore } from '@/stores/copilot-terminal/store'

/**
 * Types that cannot be opened as a resource tab. Folders and chats have no tab
 * surface; integrations are `@`-mention-only (see `MENTION_ONLY_RESOURCE_TYPES`
 * in `plus-menu-dropdown`), so they are never offered here.
 *
 * Module-scope by contract — `useAvailableResources` keys its group memo on this.
 */
const ADD_RESOURCE_EXCLUDED_TYPES: readonly MothershipResourceType[] = [
  'sources',
  'folder',
  'task',
  'integration',
] as const

const EMPTY_TERMINAL_TABS: TerminalTabState[] = []

function idsOf(resources: readonly MothershipResource[]): Set<string> {
  return new Set(resources.map(getChatResourceSelectionId))
}

/**
 * Returns the id of the nearest resource to `idx` that is in `filter`
 * (or any resource if `filter` is null). Returns undefined if nothing qualifies.
 */
function findNearestId(
  resources: MothershipResource[],
  idx: number,
  filter: Set<string> | null
): string | undefined {
  for (let offset = 1; offset < resources.length; offset++) {
    for (const candidate of [idx + offset, idx - offset]) {
      const r = resources[candidate]
      if (r && (!filter || filter.has(getChatResourceSelectionId(r))))
        return getChatResourceSelectionId(r)
    }
  }
  return undefined
}

/**
 * Builds an offscreen drag image showing all selected tabs side-by-side, so the
 * cursor visibly carries every tab in the multi-selection. The element is
 * appended to the document and removed on the next tick after the browser has
 * snapshotted it.
 */
function buildMultiDragImage(
  tabList: Element | null,
  selected: MothershipResource[]
): HTMLElement | null {
  if (!tabList || selected.length === 0) return null
  const container = document.createElement('div')
  Object.assign(container.style, {
    position: 'fixed',
    top: '-10000px',
    left: '-10000px',
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '4px',
    pointerEvents: 'none',
  } satisfies Partial<CSSStyleDeclaration>)
  let appendedAny = false
  for (const r of selected) {
    const original = tabList.querySelector<HTMLElement>(
      tabStripItemSelector(getChatResourceSelectionId(r))
    )
    if (!original) continue
    const clone = original.cloneNode(true) as HTMLElement
    clone.style.opacity = '0.95'
    container.appendChild(clone)
    appendedAny = true
  }
  if (!appendedAny) return null
  document.body.appendChild(container)
  return container
}

/**
 * Stable identity for the empty lookup across `enabled` toggles. The tab list
 * memo below takes this map as a dependency, so a fresh empty map each time
 * `enabled` flips would rebuild every tab for no change in what they say.
 */
const NO_RESOURCE_NAMES = new Map<string, string>()

/**
 * Builds a `type:id` -> current name lookup from live query data so resource
 * tabs always reflect the latest name even after a rename. Skipped entirely
 * when there are no tabs to label — a chat with no open resources must not
 * fetch four workspace-wide lists. Files resolve by id, only the open tabs'.
 */
export function useResourceNameLookup(
  workspaceId: string | undefined,
  resources: MothershipResource[]
): Map<string, string> {
  const enabled = resources.length > 0
  const owners = useMemo(
    () => [
      ...new Set(
        resources.flatMap((resource) =>
          resource.type === 'workflow' &&
          resource.workspaceId &&
          resource.workspaceId !== workspaceId
            ? [resource.workspaceId]
            : []
        )
      ),
    ],
    [resources, workspaceId]
  )
  const ownedWorkflows = useOwnerWorkflowLists(owners)
  const { data: workflows } = useWorkflows(workspaceId ?? '', {
    enabled: enabled && Boolean(workspaceId),
  })
  const { data: tables } = useTablesList(workspaceId ?? '', 'active', {
    enabled: enabled && Boolean(workspaceId),
  })
  const fileIds = useMemo(
    () =>
      resources.flatMap((resource) =>
        resource.type === 'file' && (!resource.workspaceId || resource.workspaceId === workspaceId)
          ? [resource.id]
          : []
      ),
    [resources, workspaceId]
  )
  const { byValue: filesById } = useWorkspaceFileLookups(workspaceId ?? '', 'id', fileIds, {
    enabled: enabled && Boolean(workspaceId),
  })
  const { data: knowledgeBases } = useKnowledgeBasesQuery(workspaceId ?? '', {
    enabled: enabled && Boolean(workspaceId),
  })
  const { data: folders } = useFolders(workspaceId ?? '', {
    enabled: enabled && Boolean(workspaceId),
  })
  const { data: fileFolders } = useWorkspaceFileFolders(workspaceId ?? '', 'active', {
    enabled: resources.some((resource) => resource.type === 'filefolder'),
  })

  return useMemo(() => {
    if (!enabled) return NO_RESOURCE_NAMES
    const map = new Map<string, string>()
    for (const w of workflows ?? []) if (w.name.trim()) map.set(`workflow:${w.id}`, w.name)
    for (const [index, list] of ownedWorkflows.entries()) {
      for (const workflow of list ?? [])
        if (workflow.name.trim() && workflow.workspaceId === owners[index])
          map.set(`workflow:${workflow.id}`, workflow.name)
    }
    for (const t of tables ?? []) map.set(`table:${t.id}`, t.name)
    for (const file of filesById.values()) map.set(`file:${file.id}`, file.name)
    for (const kb of knowledgeBases ?? []) map.set(`knowledgebase:${kb.id}`, kb.name)
    for (const folder of folders ?? []) map.set(`folder:${folder.id}`, folder.name)
    for (const folder of fileFolders ?? []) map.set(`filefolder:${folder.id}`, folder.name)
    return map
  }, [
    enabled,
    workflows,
    tables,
    filesById,
    knowledgeBases,
    folders,
    fileFolders,
    ownedWorkflows,
    owners,
  ])
}

/**
 * A workspace resource's tab title: its live name, else the title it was opened with, else its
 * kind (a tab opened from a link knows only its id).
 */
export function resourceTabTitle(
  resource: MothershipResource,
  nameLookup: ReadonlyMap<string, string>
): string {
  return (
    nameLookup.get(`${resource.type}:${resource.id}`)?.trim() ||
    resource.title.trim() ||
    getResourceConfig(resource.type).label
  )
}

interface ResourceTabsProps {
  organizationId?: string
  allowBuildControls?: boolean
  workspaceId?: string
  desktopScopeId: string
  chatId?: string
  resources: MothershipResource[]
  activeId: string | null
  activityIds?: ReadonlySet<string>
  /** The active resource's Open, ahead of the panel's own commands, given the title its tab shows. */
  actions?: (activeTitle: string) => ReactNode
  onRequestAddResourceOpen?: (open: () => void) => void
  onAddResourceClose?: () => Promise<void>
  /** The panel's own commands, which always close the row. */
  panelControls?: ReactNode
  /** Prefix of the tabs' element ids, so the panel content can name the active tab. */
  idPrefix?: string
  /** Id of the panel content the tabs control. */
  panelId?: string
  /**
   * Runs `leave` once the shown tab lets go of its content: at once, or after it confirms
   * discarding unsaved edits. Every gesture that closes or replaces the shown tab goes through it.
   */
  guardLeave: (leave: () => void) => void
}

/**
 * The resource panel's tab strip: the shared {@link TabStrip} plus the three
 * things only this surface has — a multi-tab selection that drags into the chat
 * as context, an add control that is a resource picker rather than a plain
 * button, and the active resource's Open trailing the row before the panel's
 * expand and close. Everything else — fixed tab widths, clipped-title tooltips, the scroll-edge fades,
 * keyboard navigation, drag reordering — comes from the strip, which is the same
 * component the browser and terminal panels nested inside this one use.
 */
export function ResourceTabs({
  organizationId,
  allowBuildControls = !organizationId,
  workspaceId,
  desktopScopeId,
  chatId,
  resources,
  activeId,
  activityIds,
  actions,
  onRequestAddResourceOpen,
  onAddResourceClose,
  panelControls,
  idPrefix,
  panelId,
  guardLeave,
}: ResourceTabsProps) {
  const nameLookup = useResourceNameLookup(workspaceId, resources)
  const {
    selectResource,
    addResource: onAddResource,
    removeResource: onRemoveResource,
    reorderResources: onReorderResources,
  } = useMothershipResources()

  const { confirmTerminalClose, confirmationDialog } = useTerminalCloseConfirmation(desktopScopeId)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const anchorIdRef = useRef<string | null>(null)
  const prevChatIdRef = useRef(chatId)
  // The drag image lives on `document.body` rather than in the React tree,
  // because `setDragImage` snapshots a real, laid-out element. Holding it lets
  // a drag whose source tab unmounts mid-gesture still be cleaned up.
  const dragImageRef = useRef<HTMLElement | null>(null)

  useEffect(
    () => () => {
      dragImageRef.current?.remove()
      dragImageRef.current = null
    },
    []
  )

  // Reset selection when switching chats — component instance persists across
  // chat switches so stale IDs would otherwise carry over.
  if (prevChatIdRef.current !== chatId) {
    prevChatIdRef.current = chatId
    setSelectedIds(new Set())
    anchorIdRef.current = null
  }

  // Browser and terminal tab titles are live page and shell state, owned by
  // the desktop app; a terminal is named after its settled foreground program.
  const browserTabs = useBrowserSessionStore((state) => state.sessions[desktopScopeId]?.tabs)
  const terminalTabs = useCopilotTerminalStore(
    (state) => state.sessions[desktopScopeId]?.tabs.tabs ?? EMPTY_TERMINAL_TABS
  )
  const settledCommands = useSettledTerminalCommands(terminalTabs)

  const tabs = useMemo<TabStripItem[]>(() => {
    const browserTitles = new Map(browserTabs?.map((tab) => [tab.tabId, browserTabTitle(tab)]))
    const terminalsById = new Map(
      terminalTabs.map((tab) => [terminalResourceId(tab.terminalId), tab])
    )
    return resources.map((resource) => {
      const terminal = resource.type === 'terminal' ? terminalsById.get(resource.id) : undefined
      return {
        id: getChatResourceSelectionId(resource),
        title:
          (resource.type === 'browser'
            ? browserTitles.get(resource.id)
            : terminal
              ? terminalTabTitle(terminal, settledCommands)
              : undefined
          )?.trim() || resourceTabTitle(resource, nameLookup),
        // A shell's label is a basename, and it may be running something it is
        // not naming yet, so hovering identifies the directory and program.
        ...(terminal ? { tooltip: terminalTooltip(terminal) } : {}),
        icon: getResourceConfig(resource.type).renderTabIcon(
          resource,
          'size-4 shrink-0',
          desktopScopeId
        ),
        active: activeId === getChatResourceSelectionId(resource),
        selected: selectedIds.size > 1 && selectedIds.has(getChatResourceSelectionId(resource)),
        attention: activityIds?.has(getChatResourceSelectionId(resource)) ?? false,
      }
    })
  }, [
    resources,
    nameLookup,
    browserTabs,
    terminalTabs,
    settledCommands,
    desktopScopeId,
    activeId,
    selectedIds,
    activityIds,
  ])
  const activeTab = tabs.find((tab) => tab.active)

  const addAndShow = useCallback(
    (resource: MothershipResource) => {
      // A browser tab or terminal is a live page or shell the desktop app
      // creates; it joins the strip through the tab list rather than as a
      // resource of its own.
      if (resource.type === 'browser') {
        void openBrowserTab(desktopScopeId)
          .then((state) => {
            if (!state?.activeTabId) return
            requestBrowserOmniboxFocus(state.activeTabId, state.scopeId)
            selectResource(state.activeTabId)
          })
          .catch(() => toast.error("Couldn't open browser tab"))
        return
      }
      if (resource.type === 'terminal') {
        void openTerminalTab(desktopScopeId, selectResource).catch(() =>
          toast.error("Couldn't open terminal")
        )
        return
      }
      // The chat owner handles optimistic state and its single ordered persistence queue.
      onAddResource(resource)
    },
    [desktopScopeId, onAddResource, selectResource]
  )

  const handleAdd = useCallback(
    (resource: MothershipResource) => {
      if (getChatResourceSelectionId(resource) === activeId) addAndShow(resource)
      else guardLeave(() => addAndShow(resource))
    },
    [activeId, addAndShow, guardLeave]
  )

  const select = useCallback(
    (id: string, source?: TabStripSelectionSource, e?: ReactMouseEvent<HTMLButtonElement>) => {
      const idx = resources.findIndex((r) => getChatResourceSelectionId(r) === id)
      const resource = resources[idx]
      if (!resource) return

      // Shift+click: contiguous range from anchor
      if (e?.shiftKey) {
        // Fall back to activeId when no explicit anchor exists (e.g. tab opened via sidebar)
        const anchorId = anchorIdRef.current ?? activeId
        const anchorIdx = anchorId
          ? resources.findIndex((r) => getChatResourceSelectionId(r) === anchorId)
          : -1
        if (anchorIdx !== -1) {
          const start = Math.min(anchorIdx, idx)
          const end = Math.max(anchorIdx, idx)
          const next = new Set<string>()
          for (let i = start; i <= end; i++) next.add(getChatResourceSelectionId(resources[i]))
          setSelectedIds(next)
          selectResource(getChatResourceSelectionId(resource))
          return
        }
      }

      // Cmd/Ctrl+click: toggle individual tab in/out of selection
      if (e?.metaKey || e?.ctrlKey) {
        const wasSelected = selectedIds.has(getChatResourceSelectionId(resource))
        if (wasSelected) {
          const next = new Set(selectedIds)
          next.delete(getChatResourceSelectionId(resource))
          setSelectedIds(next)
          // Only switch active if we just deselected the currently-active tab
          if (activeId === getChatResourceSelectionId(resource)) {
            const fallback =
              findNearestId(resources, idx, next) ?? findNearestId(resources, idx, null)
            if (fallback) selectResource(fallback)
          }
        } else {
          setSelectedIds((prev) => new Set(prev).add(getChatResourceSelectionId(resource)))
          selectResource(getChatResourceSelectionId(resource))
        }
        if (!anchorIdRef.current) anchorIdRef.current = getChatResourceSelectionId(resource)
        return
      }

      // Plain click: single-select
      anchorIdRef.current = getChatResourceSelectionId(resource)
      setSelectedIds(new Set([getChatResourceSelectionId(resource)]))
      selectResource(getChatResourceSelectionId(resource))
      // A pointer pick of a shell also hands it the keyboard; arrow-key
      // navigation along the strip keeps its own focus.
      if (resource.type === 'terminal' && source !== 'keyboard') {
        requestTerminalFocus(terminalIdFromResourceId(resource.id))
      }
    },
    [resources, selectResource, selectedIds, activeId]
  )

  const handleSelect = useCallback(
    (id: string, source?: TabStripSelectionSource, e?: ReactMouseEvent<HTMLButtonElement>) => {
      if (id === activeId) select(id, source, e)
      else guardLeave(() => select(id, source, e))
    },
    [activeId, guardLeave, select]
  )

  /**
   * Closes `targets`. Closing the shown tab moves to its nearest open neighbour, right then left,
   * so the strip does not fall back to its last tab and jump. For a desktop tab this is also the
   * neighbour the desktop app itself picks.
   */
  const close = useCallback(
    (targets: MothershipResource[], active?: MothershipResource) => {
      const closingIds = idsOf(targets)
      if (active) {
        const remaining = resources.filter((r) => !closingIds.has(getChatResourceSelectionId(r)))
        const sameKind = remaining.filter((r) => r.type === active.type)
        const activeIndex = resources.indexOf(active)
        const nextId =
          findNearestId(resources, activeIndex, idsOf(sameKind)) ??
          findNearestId(resources, activeIndex, idsOf(remaining))
        if (nextId) selectResource(nextId)
      }
      // A browser tab's page is closed natively and its resource dropped at
      // once; the tab list then confirms the removal. A shell's close answers
      // with the tab list, so its resource follows that list instead — a
      // close the desktop app refuses must not leave a running shell with no
      // tab. The shown tab closes last, or the desktop app would move to another
      // tab on its way out and that would read as the user's switch.
      const closingOrder = active ? [...targets.filter((r) => r !== active), active] : targets
      for (const r of closingOrder) {
        if (r.type === 'terminal') {
          void closeTerminal(terminalIdFromResourceId(r.id), desktopScopeId).catch(() =>
            toast.error("Couldn't close terminal")
          )
          continue
        }
        onRemoveResource(r)
        if (r.type === 'browser') {
          sendBrowserPanelAction('close-tab', { tabId: r.id }, desktopScopeId)
        }
      }
      // Clear stale selection and anchor for all removed targets
      setSelectedIds((prev) => {
        const next = new Set(prev)
        for (const removedId of closingIds) next.delete(removedId)
        return next
      })
      if (anchorIdRef.current && closingIds.has(anchorIdRef.current)) {
        anchorIdRef.current = null
      }
    },
    [desktopScopeId, onRemoveResource, resources, selectResource]
  )

  const handleClose = useCallback(
    async (id: string) => {
      const index = resources.findIndex((r) => getChatResourceSelectionId(r) === id)
      const resource = resources[index]
      if (!resource) return
      const isMulti = selectedIds.has(getChatResourceSelectionId(resource)) && selectedIds.size > 1
      const targets = isMulti
        ? resources.filter((r) => selectedIds.has(getChatResourceSelectionId(r)))
        : [resource]
      const terminalIds = targets
        .filter((target) => target.type === 'terminal')
        .map((target) => terminalIdFromResourceId(target.id))
      if (!(await confirmTerminalClose(terminalIds))) return
      const active = targets.find((r) => getChatResourceSelectionId(r) === activeId)
      if (active) guardLeave(() => close(targets, active))
      else close(targets)
    },
    [activeId, resources, selectedIds, confirmTerminalClose, guardLeave, close]
  )

  /**
   * The strip's own title for a resource: a browser tab's live page title, a
   * terminal's settled program or directory.
   */
  const withStripTitle = useCallback(
    (resource: MothershipResource): MothershipResource => {
      const title = tabs.find((tab) => tab.id === getChatResourceSelectionId(resource))?.title
      return title && title !== resource.title ? { ...resource, title } : resource
    },
    [tabs]
  )

  const handleTabDragStart = useCallback(
    (e: ReactDragEvent<HTMLDivElement>, id: string, drag: TabStripDragContext) => {
      const resource = resources.find((r) => getChatResourceSelectionId(r) === id)
      if (!resource) return
      const selected = resources
        .filter((r) => selectedIds.has(getChatResourceSelectionId(r)))
        .map(withStripTitle)
      const isMultiDrag =
        selected.length > 1 && selectedIds.has(getChatResourceSelectionId(resource))
      if (isMultiDrag) {
        e.dataTransfer.effectAllowed = 'copy'
        e.dataTransfer.setData(SIM_RESOURCES_DRAG_TYPE, JSON.stringify(selected))
        const dragImage = buildMultiDragImage(e.currentTarget.closest('[data-tab-strip]'), selected)
        if (dragImage) {
          e.dataTransfer.setDragImage(dragImage, 16, 16)
          dragImageRef.current = dragImage
          setTimeout(() => {
            dragImage.remove()
            if (dragImageRef.current === dragImage) dragImageRef.current = null
          }, 0)
        }
        // This gesture carries the whole selection out to the chat, so it is not
        // a reorder; the strip drops its drag tracking rather than showing a
        // drop indicator for a move that will never happen.
        drag.preventReorder()
        return
      }
      // `copyMove` because the strip already set `move` for its own reordering,
      // and a drop target asking for `copy` is refused outright unless copying
      // is allowed too.
      e.dataTransfer.effectAllowed = 'copyMove'
      const {
        type,
        id: resourceId,
        title,
        workspaceId: resourceWorkspaceId,
      } = withStripTitle(resource)
      e.dataTransfer.setData(
        SIM_RESOURCE_DRAG_TYPE,
        JSON.stringify({
          type,
          id: resourceId,
          title,
          ...(resourceWorkspaceId ? { workspaceId: resourceWorkspaceId } : {}),
        })
      )
    },
    [resources, selectedIds, withStripTitle]
  )

  const handleReorder = useCallback(
    (id: string, targetIndex: number) => {
      const fromIndex = resources.findIndex((r) => getChatResourceSelectionId(r) === id)
      if (fromIndex < 0 || fromIndex === targetIndex) return
      const reordered = [...resources]
      const [moved] = reordered.splice(fromIndex, 1)
      reordered.splice(targetIndex, 0, moved)
      onReorderResources(reordered)
      // Browser tabs and terminals are not stored with the chat; their order
      // lives in the desktop's native lists, which restore and the agent read
      // back.
      const nativeIndex = () => reordered.filter((r) => r.type === moved.type).indexOf(moved)
      if (moved.type === 'browser') {
        reorderBrowserTab(moved.id, nativeIndex(), desktopScopeId)
      } else if (moved.type === 'terminal') {
        void reorderTerminal(
          terminalIdFromResourceId(moved.id),
          nativeIndex(),
          desktopScopeId
        ).catch(() => toast.error("Couldn't move terminal"))
      }
    },
    [desktopScopeId, resources, onReorderResources]
  )

  return (
    <>
      {confirmationDialog}
      <TabStrip
        tabs={tabs}
        onSelect={handleSelect}
        onClose={handleClose}
        onReorder={handleReorder}
        onTabDragStart={handleTabDragStart}
        dividers={false}
        label='Resources'
        idPrefix={idPrefix}
        panelId={panelId}
        className={RESOURCE_HEADER_CLASSES.stripGeometry}
        newTabControl={
          // Offered before the chat exists too: a resource opened while composing
          // the first prompt is context for that prompt, and gating on a chat id
          // meant the panel could be opened but not filled.
          allowBuildControls && (workspaceId || organizationId) ? (
            <AddResourceDropdown
              workspaceId={workspaceId}
              organizationId={organizationId}
              onAdd={handleAdd}
              excludeTypes={ADD_RESOURCE_EXCLUDED_TYPES}
              onRequestOpen={onRequestAddResourceOpen}
              onClose={onAddResourceClose}
            />
          ) : undefined
        }
        endActions={
          <>
            {activeTab && actions?.(activeTab.title)}
            {panelControls}
          </>
        }
      />
    </>
  )
}
