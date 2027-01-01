'use client'

import {
  type ComponentType,
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  Button,
  chipVariants,
  cn,
  DisclosureToggle,
  Expandable,
  ExpandableContent,
  focusRingClass,
  handleKeyboardActivation,
  Info,
  OverflowText,
  Tooltip,
} from '@sim/emcn'
import { Lock, Search } from '@sim/emcn/icons'
import { RequestAccessModal } from '@/components/access-requests/request-access-action'
import { captureEvent } from '@/lib/posthog/client'
import { getTriggersForSidebar, hasTriggerCapability } from '@/lib/workflows/triggers/utils'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { PanelSectionHeader } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/panel-section-header'
import {
  type DragItemInfo,
  ToolbarItemContextMenu,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/toolbar/components'
import { useToolbarItemInteractions } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/toolbar/hooks'
import { LoopTool } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/subflows/loop/loop-config'
import { ParallelTool } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/subflows/parallel/parallel-config'
import { DEFAULT_BLOCK_TILE_COLOR } from '@/blocks/accent'
import { BlockTile } from '@/blocks/block-tile'
import { buildCustomBlockConfig, isCustomBlockType } from '@/blocks/custom/build-config'
import { useCustomBlockOverlayVersion } from '@/blocks/custom/client-overlay'
import { getCustomBlockTile } from '@/blocks/custom/custom-block-icon'
import { getCanonicalBlocksByCategory } from '@/blocks/registry'
import type { BlockConfig } from '@/blocks/types'
import { useCustomBlocks } from '@/hooks/queries/custom-blocks'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { usePostHog } from '@/hooks/use-posthog'
import { useSandboxBlockConstraints } from '@/hooks/use-sandbox-block-constraints'
import { useToolbarStore } from '@/stores/panel'
import type { ToolbarSectionKey } from '@/stores/panel/toolbar/store'

interface BlockItem {
  name: string
  type: string
  config?: BlockConfig
  icon?: ComponentType<{ className?: string }>
  bgColor?: string
  docsLink?: string
  restricted?: boolean
}

interface RestrictedBlockItem extends BlockItem {
  section: 'triggers' | 'blocks' | 'tools'
}

interface ToolbarItemProps {
  item: BlockItem
  isTrigger: boolean
  /** Left out, with `onClick`, for someone who can't edit: the item is then only listed. */
  onDragStart?: (
    e: React.DragEvent<HTMLElement>,
    type: string,
    enableTriggerMode: boolean,
    dragItemInfo?: DragItemInfo
  ) => void
  onClick?: (type: string, enableTriggerMode: boolean) => void
  onContextMenu: (e: React.MouseEvent, type: string, isTrigger: boolean, docsLink?: string) => void
  itemRef: (el: HTMLDivElement | null) => void
  /** Why adding is paused (offline): the item stays listed and focusable, disabled. */
  pausedReason?: string
}

/**
 * A section's rows: 2px in from the panel edge, and each row pads 6px, so a row's tile sits on the
 * section label's 8px line with its hover fill past it (as the editor's Connections rows do).
 */
const TOOLBAR_LIST_CLASS = 'flex flex-col gap-0.5 px-0.5'

const ToolbarItem = memo(function ToolbarItem({
  item,
  isTrigger,
  onDragStart,
  onClick,
  onContextMenu,
  itemRef,
  pausedReason,
}: ToolbarItemProps) {
  const Icon = item.icon
  const isTriggerCapable = isTrigger && item.config ? hasTriggerCapability(item.config) : false

  const paused = Boolean(pausedReason) && !item.restricted && onClick !== undefined
  const draggable = !item.restricted && !paused && onDragStart !== undefined

  const handleDragStart = useCallback(
    (e: React.DragEvent<HTMLElement>) => {
      const iconContainer = e.currentTarget.querySelector<HTMLElement>('[data-toolbar-item-icon]')
      onDragStart?.(e, item.type, isTriggerCapable, {
        name: item.name,
        bgColor: item.bgColor ?? DEFAULT_BLOCK_TILE_COLOR,
        iconContainer,
      })
    },
    [item.type, item.name, item.bgColor, isTriggerCapable, onDragStart]
  )

  const addBlockToPanel = useCallback(() => {
    onClick?.(item.type, isTriggerCapable)
  }, [item.type, isTriggerCapable, onClick])

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      onContextMenu(e, item.type, isTrigger, item.docsLink ?? item.config?.docsLink)
    },
    [item, isTrigger, onContextMenu]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      handleKeyboardActivation(event, () => onClick?.(item.type, isTriggerCapable), {
        stopPropagation: true,
      })
    },
    [item.type, isTriggerCapable, onClick]
  )

  const row = (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- role is 'button' whenever it takes the handlers; the row is also a drag source
    <div
      ref={itemRef}
      role={onClick ? 'button' : undefined}
      aria-label={
        !onClick
          ? undefined
          : item.restricted
            ? `View or request access to ${item.name}`
            : `Add ${item.name}`
      }
      aria-disabled={paused || undefined}
      tabIndex={-1}
      draggable={draggable}
      onDragStart={draggable ? handleDragStart : undefined}
      onClick={onClick && !paused ? addBlockToPanel : undefined}
      onContextMenu={item.restricted ? undefined : handleContextMenu}
      className={cn(
        chipVariants({ fullWidth: true }),
        'px-1.5 focus-visible:bg-[var(--surface-hover)]',
        paused
          ? 'cursor-not-allowed opacity-40'
          : draggable
            ? 'active:cursor-grabbing'
            : !onClick && 'cursor-default'
      )}
      onKeyDown={onClick && !paused ? handleKeyDown : undefined}
    >
      <BlockTile
        blockType={item.type}
        icon={Icon}
        bgColor={item.bgColor}
        data-toolbar-item-icon=''
      />
      <OverflowText label={item.name} className='flex-1 text-[var(--text-primary)]' />
      {item.restricted && <Lock className='size-3.5 text-[var(--text-icon)]' aria-hidden />}
    </div>
  )

  if (!paused) return row

  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{row}</Tooltip.Trigger>
      <Tooltip.Content>{pausedReason}</Tooltip.Content>
    </Tooltip.Root>
  )
})

/**
 * Cached triggers data - lazy initialized on first access (client-side only)
 */
let cachedTriggers: BlockItem[] | null = null

/**
 * Block-overlay version the caches below were built against. The registry's
 * output is no longer static — a block-visibility hydrate (preview reveal /
 * kill switch) bumps the shared overlay version — so the caches are keyed to
 * it and dropped when it moves. -1 = never built.
 */
let cachedAtOverlayVersion = -1

/** Drop all three caches when the overlay version moved since they were built. */
function syncCachesToOverlayVersion(version: number) {
  if (cachedAtOverlayVersion === version) return
  cachedAtOverlayVersion = version
  cachedTriggers = null
  cachedBlocks = null
  cachedTools = null
}

/**
 * Gets triggers data, computing it once per overlay version and caching for
 * subsequent calls. Non-integration triggers (Start, Schedule, Webhook Trigger) are
 * prioritized first, followed by all other triggers sorted alphabetically.
 */
function getTriggers(overlayVersion: number): BlockItem[] {
  syncCachesToOverlayVersion(overlayVersion)
  if (cachedTriggers === null) {
    const allTriggers = getTriggersForSidebar()
    const priorityOrder = ['Start', 'Schedule', 'Webhook Trigger']

    const sortedTriggers = allTriggers.sort((a, b) => {
      const aIndex = priorityOrder.indexOf(a.name)
      const bIndex = priorityOrder.indexOf(b.name)
      const aHasPriority = aIndex !== -1
      const bHasPriority = bIndex !== -1

      if (aHasPriority && bHasPriority) return aIndex - bIndex
      if (aHasPriority) return -1
      if (bHasPriority) return 1
      return a.name.localeCompare(b.name)
    })

    cachedTriggers = sortedTriggers.map((trigger) => ({
      name: trigger.name,
      type: trigger.type,
      config: trigger,
      icon: trigger.icon,
      bgColor: trigger.bgColor,
      docsLink: trigger.docsLink,
    }))
  }
  return cachedTriggers
}

/**
 * Cached first-party blocks (`category === 'blocks'`) plus Loop / Parallel subflow tools.
 * Lazy initialized on first access (client-side only).
 */
let cachedBlocks: BlockItem[] | null = null

/**
 * Cached third-party integration tools (`category === 'tools'`).
 * Lazy initialized on first access (client-side only).
 */
let cachedTools: BlockItem[] | null = null

function ensureBlockCaches() {
  if (cachedBlocks !== null && cachedTools !== null) return

  // Exclude custom (deploy-as-block) blocks — they render in their own reactive
  // "Custom Blocks" section, never in the static Core Blocks / Integrations caches.
  const regularBlockConfigs = getCanonicalBlocksByCategory('blocks').filter(
    (b) => !isCustomBlockType(b.type)
  )
  const toolConfigs = getCanonicalBlocksByCategory('tools').filter(
    (b) => !isCustomBlockType(b.type)
  )

  const regularBlockItems: BlockItem[] = regularBlockConfigs.map((block) => ({
    name: block.name,
    type: block.type,
    config: block,
    icon: block.icon,
    bgColor: block.bgColor,
  }))

  regularBlockItems.push({
    name: LoopTool.name,
    type: LoopTool.type,
    icon: LoopTool.icon,
    bgColor: LoopTool.bgColor,
    docsLink: LoopTool.docsLink,
  })

  regularBlockItems.push({
    name: ParallelTool.name,
    type: ParallelTool.type,
    icon: ParallelTool.icon,
    bgColor: ParallelTool.bgColor,
    docsLink: ParallelTool.docsLink,
  })

  const toolItems: BlockItem[] = toolConfigs.map((block) => ({
    name: block.name,
    type: block.type,
    config: block,
    icon: block.icon,
    bgColor: block.bgColor,
  }))

  regularBlockItems.sort((a, b) => a.name.localeCompare(b.name))
  toolItems.sort((a, b) => a.name.localeCompare(b.name))

  cachedBlocks = regularBlockItems
  cachedTools = toolItems
}

function getBlocks(overlayVersion: number): BlockItem[] {
  syncCachesToOverlayVersion(overlayVersion)
  ensureBlockCaches()
  return cachedBlocks as BlockItem[]
}

function getTools(overlayVersion: number): BlockItem[] {
  syncCachesToOverlayVersion(overlayVersion)
  ensureBlockCaches()
  return cachedTools as BlockItem[]
}

interface ToolbarSectionProps {
  label: string
  sectionKey: ToolbarSectionKey
  items: BlockItem[]
  isTrigger: boolean
  expanded: boolean
  searching: boolean
  animate: boolean
  onToggle: (key: ToolbarSectionKey) => void
  getItemRef: (index: number) => (el: HTMLDivElement | null) => void
  onDragStart: ToolbarItemProps['onDragStart']
  onItemClick: ToolbarItemProps['onClick']
  onContextMenu: ToolbarItemProps['onContextMenu']
  pausedReason?: string
}

const ToolbarSection = memo(function ToolbarSection({
  label,
  sectionKey,
  items,
  isTrigger,
  expanded,
  searching,
  animate,
  onToggle,
  getItemRef,
  onDragStart,
  onItemClick,
  onContextMenu,
  pausedReason,
}: ToolbarSectionProps) {
  const toggle = useCallback(() => onToggle(sectionKey), [onToggle, sectionKey])

  if (items.length === 0) return null

  return (
    <section>
      <div className='sticky top-0 z-10 flex w-full shrink-0 items-center gap-2 bg-[var(--bg)] px-2 pt-3 pb-2'>
        <DisclosureToggle
          label={label}
          expanded={expanded}
          onToggle={toggle}
          disabled={searching}
          className='flex-1'
        />
      </div>
      <Expandable expanded={expanded}>
        <ExpandableContent className={animate ? undefined : 'animate-none!'}>
          <div className={TOOLBAR_LIST_CLASS}>
            {items.map((item, index) => (
              <ToolbarItem
                key={item.type}
                item={item}
                isTrigger={isTrigger}
                onDragStart={onDragStart}
                onClick={onItemClick}
                onContextMenu={onContextMenu}
                itemRef={getItemRef(index)}
                pausedReason={pausedReason}
              />
            ))}
          </div>
        </ExpandableContent>
      </Expandable>
    </section>
  )
})

interface ToolbarProps {
  /** Whether the toolbar tab is currently active */
  isActive?: boolean
  /** Whether the viewer can add blocks; without it the items are only listed (no drag, click or Add to canvas). */
  canAddBlocks: boolean
  /** Why adding is paused (offline): items don't drag or add, and Add to canvas shows disabled. */
  addPausedReason?: string
}

/**
 * Imperative handle exposed by the Toolbar component.
 */
interface ToolbarRef {
  /**
   * Focuses the search input and ensures search mode is active.
   */
  focusSearch: () => void
}

/**
 * Toolbar component displaying triggers, blocks, and tools in a single scrollable
 * view with three collapsible sections. Each section is independently expandable
 * and its state is persisted across reloads.
 *
 * @param props - Component props
 * @param props.isActive - Whether the toolbar tab is currently active
 * @returns Toolbar view with triggers, blocks, and tools sections
 */
export const Toolbar = memo(
  forwardRef<ToolbarRef, ToolbarProps>(function Toolbar(
    { isActive = true, canAddBlocks, addPausedReason }: ToolbarProps,
    ref
  ) {
    const rootRef = useRef<HTMLDivElement>(null)
    const searchInputRef = useRef<HTMLInputElement>(null)
    const triggerItemRefs = useRef<Array<HTMLDivElement | null>>([])
    const blockItemRefs = useRef<Array<HTMLDivElement | null>>([])
    const customBlockItemRefs = useRef<Array<HTMLDivElement | null>>([])
    const toolItemRefs = useRef<Array<HTMLDivElement | null>>([])
    const restrictedItemRefs = useRef<Array<HTMLDivElement | null>>([])

    const triggerRefCallbacks = useRef<Record<number, (el: HTMLDivElement | null) => void>>({})
    const blockRefCallbacks = useRef<Record<number, (el: HTMLDivElement | null) => void>>({})
    const customBlockRefCallbacks = useRef<Record<number, (el: HTMLDivElement | null) => void>>({})
    const toolRefCallbacks = useRef<Record<number, (el: HTMLDivElement | null) => void>>({})
    const restrictedRefCallbacks = useRef<Record<number, (el: HTMLDivElement | null) => void>>({})

    const getTriggerRefCallback = useCallback((index: number) => {
      if (!triggerRefCallbacks.current[index]) {
        triggerRefCallbacks.current[index] = (el) => {
          triggerItemRefs.current[index] = el
        }
      }
      return triggerRefCallbacks.current[index]
    }, [])

    const getBlockRefCallback = useCallback((index: number) => {
      if (!blockRefCallbacks.current[index]) {
        blockRefCallbacks.current[index] = (el) => {
          blockItemRefs.current[index] = el
        }
      }
      return blockRefCallbacks.current[index]
    }, [])

    const getCustomBlockRefCallback = useCallback((index: number) => {
      if (!customBlockRefCallbacks.current[index]) {
        customBlockRefCallbacks.current[index] = (el) => {
          customBlockItemRefs.current[index] = el
        }
      }
      return customBlockRefCallbacks.current[index]
    }, [])

    const getToolRefCallback = useCallback((index: number) => {
      if (!toolRefCallbacks.current[index]) {
        toolRefCallbacks.current[index] = (el) => {
          toolItemRefs.current[index] = el
        }
      }
      return toolRefCallbacks.current[index]
    }, [])

    const getRestrictedRefCallback = (index: number) => {
      if (!restrictedRefCallbacks.current[index]) {
        restrictedRefCallbacks.current[index] = (el) => {
          restrictedItemRefs.current[index] = el
        }
      }
      return restrictedRefCallbacks.current[index]
    }

    const posthog = usePostHog()
    const { filterBlocks, isBlockRequestable } = usePermissionConfig()
    const [requestedBlockType, setRequestedBlockType] = useState<string | null>(null)
    const sandboxAllowedBlocks = useSandboxBlockConstraints()

    const expandedSections = useToolbarStore((state) => state.expandedSections)
    const setSectionExpanded = useToolbarStore((state) => state.setSectionExpanded)

    const [isSearchActive, setIsSearchActive] = useState(false)
    const [searchQuery, setSearchQuery] = useState('')
    /**
     * Collapsible animations are only enabled after the user explicitly toggles
     * a section. Reset when the tab becomes inactive so the next visibility
     * cycle (display: none → block) does not replay the open animation —
     * CSS animations restart whenever a hidden ancestor becomes visible again.
     */
    const [animationsEnabled, setAnimationsEnabled] = useState(false)
    const [prevIsActive, setPrevIsActive] = useState(isActive)
    if (isActive !== prevIsActive) {
      setPrevIsActive(isActive)
      if (!isActive) {
        setIsSearchActive(false)
        setSearchQuery('')
        setAnimationsEnabled(false)
      }
    }

    const [contextMenuPosition, setContextMenuPosition] = useState({ x: 0, y: 0 })
    const contextMenuRef = useRef<HTMLDivElement>(null)
    const [activeItemInfo, setActiveItemInfo] = useState<{
      type: string
      isTrigger: boolean
      docsLink?: string
    } | null>(null)
    const isContextMenuOpen = activeItemInfo !== null

    const { handleDragStart, handleItemClick } = useToolbarItemInteractions()
    const addDragStart = canAddBlocks ? handleDragStart : undefined
    const addItemClick = canAddBlocks ? handleItemClick : undefined

    const { workspaceId, workflowId: currentWorkflowId } = useWorkflowScope()
    const { data: customBlocksData } = useCustomBlocks(workspaceId)

    // Re-read the block lists whenever the overlay version bumps (custom-block
    // or block-visibility hydrate) — the module caches are keyed to it.
    const blockOverlayVersion = useCustomBlockOverlayVersion()
    const allTriggers = getTriggers(blockOverlayVersion)
    const allBlocks = getBlocks(blockOverlayVersion)
    const allTools = getTools(blockOverlayVersion)
    const requestedBlock = requestedBlockType
      ? (allTriggers.find((item) => item.type === requestedBlockType) ??
        allBlocks.find((item) => item.type === requestedBlockType) ??
        allTools.find((item) => item.type === requestedBlockType))
      : undefined

    if (requestedBlockType !== null && (!requestedBlock || !workspaceId)) {
      setRequestedBlockType(null)
    }

    // Published custom blocks are their own section. Exclude disabled blocks (still
    // resolvable so placed instances survive, but not offered for new placement) and
    // the block bound to the CURRENT workflow — adding a workflow's own block recurses.
    const allCustomBlocks = useMemo(() => {
      if (!customBlocksData?.length) return []
      return customBlocksData
        .filter((cb) => cb.enabled && cb.workflowId !== currentWorkflowId)
        .map((cb) => {
          const { icon, bgColor } = getCustomBlockTile(cb.iconUrl)
          return {
            name: cb.name,
            type: cb.type,
            config: buildCustomBlockConfig(
              {
                type: cb.type,
                name: cb.name,
                description: cb.description,
                workflowId: cb.workflowId,
                exposedOutputs: cb.exposedOutputs,
              },
              cb.inputFields,
              { icon, bgColor }
            ),
            icon,
            bgColor,
          } satisfies BlockItem
        })
        .sort((a, b) => a.name.localeCompare(b.name))
    }, [customBlocksData, currentWorkflowId])

    const handleRequestItemClick = useCallback((type: string) => {
      setRequestedBlockType(type)
    }, [])

    const visibleTriggers = useMemo(() => {
      if (sandboxAllowedBlocks !== null) return []
      return filterBlocks(allTriggers)
    }, [filterBlocks, allTriggers, sandboxAllowedBlocks])

    const visibleBlocks = useMemo(() => {
      const permitted = filterBlocks(allBlocks)
      if (sandboxAllowedBlocks === null) return permitted
      return permitted.filter((b) => sandboxAllowedBlocks.includes(b.type))
    }, [filterBlocks, allBlocks, sandboxAllowedBlocks])

    const visibleCustomBlocks = useMemo(() => {
      const permitted = filterBlocks(allCustomBlocks)
      if (sandboxAllowedBlocks === null) return permitted
      return permitted.filter((b) => sandboxAllowedBlocks.includes(b.type))
    }, [filterBlocks, allCustomBlocks, sandboxAllowedBlocks])

    const visibleTools = useMemo(() => {
      const permitted = filterBlocks(allTools)
      if (sandboxAllowedBlocks === null) return permitted
      return permitted.filter((b) => sandboxAllowedBlocks.includes(b.type))
    }, [filterBlocks, allTools, sandboxAllowedBlocks])

    const restrictedItems = useMemo((): RestrictedBlockItem[] => {
      const categories = [
        { section: 'triggers', items: sandboxAllowedBlocks === null ? allTriggers : [] },
        { section: 'blocks', items: allBlocks },
        { section: 'tools', items: allTools },
      ] as const
      return categories.flatMap(({ section, items }) =>
        items
          .filter(
            (item) =>
              !isCustomBlockType(item.type) &&
              isBlockRequestable(item.type) &&
              (sandboxAllowedBlocks === null || sandboxAllowedBlocks.includes(item.type))
          )
          .map((item) => ({ ...item, restricted: true, section }))
      )
    }, [allTriggers, allBlocks, allTools, isBlockRequestable, sandboxAllowedBlocks])

    const normalizedQuery = searchQuery.trim().toLowerCase()
    const isSearching = normalizedQuery.length > 0

    const filteredTriggers = useMemo(() => {
      if (!isSearching) return visibleTriggers
      return visibleTriggers.filter((trigger) =>
        trigger.name.toLowerCase().includes(normalizedQuery)
      )
    }, [visibleTriggers, isSearching, normalizedQuery])

    const filteredBlocks = useMemo(() => {
      if (!isSearching) return visibleBlocks
      return visibleBlocks.filter((block) => block.name.toLowerCase().includes(normalizedQuery))
    }, [visibleBlocks, isSearching, normalizedQuery])

    const filteredCustomBlocks = useMemo(() => {
      if (!isSearching) return visibleCustomBlocks
      return visibleCustomBlocks.filter((block) =>
        block.name.toLowerCase().includes(normalizedQuery)
      )
    }, [visibleCustomBlocks, isSearching, normalizedQuery])

    const filteredTools = useMemo(() => {
      if (!isSearching) return visibleTools
      return visibleTools.filter((tool) => tool.name.toLowerCase().includes(normalizedQuery))
    }, [visibleTools, isSearching, normalizedQuery])

    const filteredRestrictedItems = useMemo(() => {
      if (!isSearching) return restrictedItems
      return restrictedItems.filter((item) => item.name.toLowerCase().includes(normalizedQuery))
    }, [restrictedItems, isSearching, normalizedQuery])

    /**
     * Trim ref arrays to current filtered length to prevent stale refs from
     * polluting keyboard navigation when items disappear (search, sandbox).
     */
    triggerItemRefs.current.length = filteredTriggers.length
    blockItemRefs.current.length = filteredBlocks.length
    customBlockItemRefs.current.length = filteredCustomBlocks.length
    toolItemRefs.current.length = filteredTools.length
    restrictedItemRefs.current.length = filteredRestrictedItems.length

    /**
     * Section expansion is derived during search (force-expand sections with
     * matches, hide sections with zero matches via items.length === 0). When
     * not searching, the persisted store state drives expansion.
     */
    const sectionExpanded: Record<ToolbarSectionKey, boolean> = {
      triggers: isSearching ? filteredTriggers.length > 0 : expandedSections.triggers,
      blocks: isSearching ? filteredBlocks.length > 0 : expandedSections.blocks,
      customBlocks: isSearching ? filteredCustomBlocks.length > 0 : expandedSections.customBlocks,
      tools: isSearching ? filteredTools.length > 0 : expandedSections.tools,
    }

    const handleSectionToggle = useCallback(
      (key: ToolbarSectionKey) => {
        if (isSearching) return
        setAnimationsEnabled(true)
        setSectionExpanded(key, !expandedSections[key])
      },
      [isSearching, expandedSections, setSectionExpanded]
    )

    const focusSearch = useCallback(() => {
      setIsSearchActive(true)
      queueMicrotask(() => searchInputRef.current?.focus())
    }, [])

    useImperativeHandle(ref, () => ({ focusSearch }), [focusSearch])

    /**
     * Handle search input blur.
     *
     * If the search query is empty, deactivate search mode to show the search icon again.
     * If there's a query, keep search mode active so ArrowUp/Down navigation continues
     * to work after focus moves into the section lists.
     */
    const handleSearchBlur = (event: React.FocusEvent<HTMLInputElement>) => {
      if (!searchQuery.trim() && !rootRef.current?.contains(event.relatedTarget)) {
        setIsSearchActive(false)
      }
    }

    const handleItemContextMenu = useCallback(
      (e: React.MouseEvent, type: string, isTrigger: boolean, docsLink?: string) => {
        e.preventDefault()
        e.stopPropagation()
        if (!canAddBlocks && !docsLink) return
        setContextMenuPosition({ x: e.clientX, y: e.clientY })
        setActiveItemInfo({ type, isTrigger, docsLink })
      },
      [canAddBlocks]
    )

    const closeContextMenu = useCallback(() => {
      setActiveItemInfo(null)
    }, [])

    const handleContextMenuAddToCanvas = useCallback(() => {
      if (activeItemInfo) {
        handleItemClick(activeItemInfo.type, activeItemInfo.isTrigger)
      }
    }, [activeItemInfo, handleItemClick])

    const handleViewDocumentation = useCallback(() => {
      if (activeItemInfo?.docsLink) {
        window.open(activeItemInfo.docsLink, '_blank', 'noopener,noreferrer')
        captureEvent(posthog, 'docs_opened', {
          source: 'toolbar_context_menu',
          block_type: activeItemInfo.type,
        })
      }
    }, [activeItemInfo, posthog])

    useEffect(() => {
      if (!isContextMenuOpen) return

      const handleClickOutside = (e: MouseEvent) => {
        if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
          closeContextMenu()
        }
      }

      const timeoutId = setTimeout(() => {
        document.addEventListener('click', handleClickOutside)
      }, 0)

      return () => {
        clearTimeout(timeoutId)
        document.removeEventListener('click', handleClickOutside)
      }
    }, [isContextMenuOpen, closeContextMenu])

    /**
     * Keyboard navigation follows visible section order, ending with access requests.
     *
     * - Active only when the toolbar tab is active and search mode is on.
     * - Skips collapsed or empty sections so focus only lands on visible items.
     * - ArrowDown traverses search → triggers → blocks → custom blocks → tools → access required.
     * - ArrowUp moves backward; from the first item of the first visible section
     *   it wraps back to the search input.
     */
    useEffect(() => {
      if (!isActive || !isSearchActive) return

      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return

        const activeEl = document.activeElement as HTMLElement | null
        const toolbarRoot = rootRef.current
        if (!toolbarRoot || !activeEl || !toolbarRoot.contains(activeEl)) return

        type SectionList = {
          key: ToolbarSectionKey | 'restricted'
          items: HTMLDivElement[]
        }

        const allSections: SectionList[] = [
          {
            key: 'triggers',
            items: sectionExpanded.triggers
              ? triggerItemRefs.current.filter((el): el is HTMLDivElement => el !== null)
              : [],
          },
          {
            key: 'blocks',
            items: sectionExpanded.blocks
              ? blockItemRefs.current.filter((el): el is HTMLDivElement => el !== null)
              : [],
          },
          {
            key: 'customBlocks',
            items: sectionExpanded.customBlocks
              ? customBlockItemRefs.current.filter((el): el is HTMLDivElement => el !== null)
              : [],
          },
          {
            key: 'tools',
            items: sectionExpanded.tools
              ? toolItemRefs.current.filter((el): el is HTMLDivElement => el !== null)
              : [],
          },
        ]
        allSections.push({
          key: 'restricted',
          items: restrictedItemRefs.current.filter((el): el is HTMLDivElement => el !== null),
        })
        const sections = allSections.filter((section) => section.items.length > 0)

        let sectionIndex = -1
        let itemIndex = -1
        const isSearch = activeEl === searchInputRef.current

        if (!isSearch) {
          for (let s = 0; s < sections.length; s++) {
            const idx = sections[s].items.findIndex(
              (el) => el === activeEl || el.contains(activeEl)
            )
            if (idx !== -1) {
              sectionIndex = s
              itemIndex = idx
              break
            }
          }
        }

        const focusItem = (sIdx: number, iIdx: number) => {
          const el = sections[sIdx]?.items[iIdx]
          if (el) {
            event.preventDefault()
            event.stopPropagation()
            el.focus()
          }
        }

        const focusSearchInput = () => {
          if (searchInputRef.current) {
            event.preventDefault()
            event.stopPropagation()
            searchInputRef.current.focus()
          }
        }

        if (event.key === 'ArrowDown') {
          if (isSearch || sectionIndex === -1) {
            if (sections.length > 0) focusItem(0, 0)
            return
          }
          const currentSection = sections[sectionIndex]
          if (itemIndex < currentSection.items.length - 1) {
            focusItem(sectionIndex, itemIndex + 1)
            return
          }
          if (sectionIndex < sections.length - 1) {
            focusItem(sectionIndex + 1, 0)
          }
          return
        }

        if (event.key === 'ArrowUp') {
          if (isSearch || sectionIndex === -1) return
          if (itemIndex > 0) {
            focusItem(sectionIndex, itemIndex - 1)
            return
          }
          if (sectionIndex > 0) {
            const prev = sections[sectionIndex - 1]
            focusItem(sectionIndex - 1, prev.items.length - 1)
            return
          }
          focusSearchInput()
        }
      }

      window.addEventListener('keydown', handleKeyDown)
      return () => window.removeEventListener('keydown', handleKeyDown)
    }, [
      isActive,
      isSearchActive,
      sectionExpanded.triggers,
      sectionExpanded.blocks,
      sectionExpanded.customBlocks,
      sectionExpanded.tools,
    ])

    return (
      <div
        ref={rootRef}
        data-toolbar-root
        data-search-active={isSearchActive ? 'true' : 'false'}
        className='flex h-full flex-col'
      >
        {/* Header */}
        <PanelSectionHeader
          role='button'
          tabIndex={0}
          className={cn('cursor-pointer', focusRingClass)}
          onClick={focusSearch}
          onKeyDown={(event) => handleKeyboardActivation(event, focusSearch)}
        >
          <h2 className='text-sm text-[var(--text-primary)]'>Toolbar</h2>
          <div className='flex shrink-0 items-center gap-2'>
            {!isSearchActive ? (
              <Button
                variant='quiet'
                size='icon-sm'
                edge='end'
                aria-label='Search toolbar'
                onClick={focusSearch}
              >
                <Search className='size-3.5' />
              </Button>
            ) : (
              <input
                ref={searchInputRef}
                type='text'
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onBlur={handleSearchBlur}
                className='h-6 w-full border-none bg-transparent pr-0.5 text-right text-control text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-hidden'
              />
            )}
          </div>
        </PanelSectionHeader>

        {requestedBlock && workspaceId && (
          <RequestAccessModal
            key={`${workspaceId}:${requestedBlock.type}`}
            scope={{ kind: 'workspace', workspaceId }}
            target={{ kind: 'integration', id: requestedBlock.type }}
            label={requestedBlock.name}
            onClose={() => setRequestedBlockType(null)}
          />
        )}

        {/* Single scroll container with three collapsible sections */}
        <div className='flex flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-none pb-3'>
          <ToolbarSection
            label='Triggers'
            sectionKey='triggers'
            items={filteredTriggers}
            isTrigger={true}
            expanded={sectionExpanded.triggers}
            searching={isSearching}
            animate={animationsEnabled}
            onToggle={handleSectionToggle}
            getItemRef={getTriggerRefCallback}
            onDragStart={addDragStart}
            onItemClick={addItemClick}
            onContextMenu={handleItemContextMenu}
            pausedReason={addPausedReason}
          />
          <ToolbarSection
            label='Core blocks'
            sectionKey='blocks'
            items={filteredBlocks}
            isTrigger={false}
            expanded={sectionExpanded.blocks}
            searching={isSearching}
            animate={animationsEnabled}
            onToggle={handleSectionToggle}
            getItemRef={getBlockRefCallback}
            onDragStart={addDragStart}
            onItemClick={addItemClick}
            onContextMenu={handleItemContextMenu}
            pausedReason={addPausedReason}
          />
          {allCustomBlocks.length > 0 && (
            <ToolbarSection
              label='Custom blocks'
              sectionKey='customBlocks'
              items={filteredCustomBlocks}
              isTrigger={false}
              expanded={sectionExpanded.customBlocks}
              searching={isSearching}
              animate={animationsEnabled}
              onToggle={handleSectionToggle}
              getItemRef={getCustomBlockRefCallback}
              onDragStart={addDragStart}
              onItemClick={addItemClick}
              onContextMenu={handleItemContextMenu}
              pausedReason={addPausedReason}
            />
          )}
          <ToolbarSection
            label='Integrations'
            sectionKey='tools'
            items={filteredTools}
            isTrigger={false}
            expanded={sectionExpanded.tools}
            searching={isSearching}
            animate={animationsEnabled}
            onToggle={handleSectionToggle}
            getItemRef={getToolRefCallback}
            onDragStart={addDragStart}
            onItemClick={addItemClick}
            onContextMenu={handleItemContextMenu}
            pausedReason={addPausedReason}
          />
          {filteredRestrictedItems.length > 0 && (
            <section aria-label='Access required'>
              <div className='sticky top-0 z-10 flex w-full items-center gap-2 bg-[var(--bg)] px-2 pt-3 pb-2'>
                <span className='flex-1 text-control text-[var(--text-muted)]'>
                  Access required
                </span>
                <Info>Ask your organization admin for access to these blocks</Info>
              </div>
              <div className={TOOLBAR_LIST_CLASS}>
                {filteredRestrictedItems.map((item, index) => (
                  <ToolbarItem
                    key={`${item.section}-${item.type}`}
                    item={item}
                    isTrigger={item.section === 'triggers'}
                    onDragStart={handleDragStart}
                    onClick={handleRequestItemClick}
                    onContextMenu={handleItemContextMenu}
                    itemRef={getRestrictedRefCallback(index)}
                  />
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Toolbar Item Context Menu */}
        <ToolbarItemContextMenu
          isOpen={isContextMenuOpen}
          position={contextMenuPosition}
          menuRef={contextMenuRef}
          onClose={closeContextMenu}
          onAddToCanvas={canAddBlocks ? handleContextMenuAddToCanvas : undefined}
          addPausedReason={addPausedReason}
          onViewDocumentation={activeItemInfo?.docsLink ? handleViewDocumentation : undefined}
        />
      </div>
    )
  })
)
