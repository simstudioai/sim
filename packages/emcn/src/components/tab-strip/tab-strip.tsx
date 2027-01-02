'use client'

import {
  type DragEvent as ReactDragEvent,
  forwardRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  animate,
  AnimatePresence,
  type AnimationPlaybackControls,
  motion,
  useReducedMotion,
} from 'framer-motion'
import { Plus, X } from '../../icons'
import { cn } from '../../lib/cn'
import { horizontalWheelPosition } from '../../lib/horizontal-wheel'
import { EASE_IN_OUT } from '../../lib/motion'
import { Button } from '../button/button'
import { forcedColorsSelectedClass } from '../chip/chrome'
import { OverflowText } from '../overflow-text/overflow-text'
import { RowActions, rowActionsGroupClass } from '../row-actions/row-actions'
import {
  SCROLL_FADE_BAND_PX,
  scrollFadeAttributes,
  scrollFadeXClass,
} from '../scroll-fade/scroll-fade'
import { Tooltip } from '../tooltip/tooltip'
import { TabStripAction } from './action'

const DRAG_EDGE_ZONE = 40
const DRAG_SCROLL_SPEED = 8
const TAB_TRANSITION = { duration: 0.1, ease: EASE_IN_OUT }

/**
 * A scroller clips on both axes, so on a touch phone the tab scroller pads out into the strip's
 * height, up to 44px, to hold its close buttons' 44px hit areas; the negative margin cancels the
 * padding so the band's layout does not move.
 */
const TOUCH_SCROLLER_REACH =
  'max-md:pointer-coarse:-my-[max(0px,calc((min(44px,var(--tab-strip-height,34px))-var(--tab-strip-band,30px))/2))] max-md:pointer-coarse:py-[max(0px,calc((min(44px,var(--tab-strip-height,34px))-var(--tab-strip-band,30px))/2))]'

/**
 * Fixed duration for bringing the active tab into view. Native smooth scrolling
 * takes longer the further it travels, so a crowded strip crawled across dozens
 * of tabs.
 */
const REVEAL_SCROLL_TRANSITION = { duration: 0.2, ease: TAB_TRANSITION.ease }

/**
 * Width, not flex-basis: `flex-1` compiles to `flex: 1 1 0%`, and Tailwind emits
 * the `flex` shorthand after `flex-basis`, so pairing the two silently discarded
 * the basis and left every tab sized by its own title.
 *
 * Floating tabs keep their content width, capped at 200px, and never shrink: a
 * crowded row scrolls under its edge fade rather than cutting every title short.
 * Their 112px minimum leaves 48px for the title beside a 16px icon and visible
 * close button, including OverflowText's fade. Keep the same minimum in every
 * interaction state so revealing actions never shifts tabs beneath the pointer.
 * Touch layouts reserve both action slots even when no activity indicator is
 * present, so activity changes cannot resize tabs.
 */
const TAB_WIDTH: Record<TabStripVariant, string> = {
  floating: 'min-w-28 max-w-[var(--tab-strip-max-tab-width,200px)] shrink-0',
  underline: 'max-w-[var(--tab-strip-max-tab-width,200px)] shrink-0',
}

/** The resting shape of a tab that is not the active one. */
const TAB_SHAPE: Record<TabStripVariant, string> = {
  // No shape at all at rest: bare labels, so the row reads as one quiet line
  // rather than a strip of buttons competing with the panel's own controls. A
  // shape appears on hover, which is where the close affordance lives.
  floating: 'rounded-lg text-[var(--text-primary)] hover-hover:bg-[var(--surface-hover)]',
  underline:
    'rounded-none border-transparent border-b-2 text-[var(--text-muted)] hover-hover:bg-transparent hover-hover:text-[var(--text-body)]',
}

/**
 * The active tab. `floating` reads by fill, `underline` by its bottom rule.
 * Forced colours turn every variant's marker into the `Highlight` fill (see the
 * button).
 */
const TAB_ACTIVE: Record<TabStripVariant, string> = {
  floating:
    'hover-hover:bg-[var(--surface-active)]! hover-hover:text-[var(--text-primary)]! bg-[var(--surface-active)] text-[var(--text-primary)]',
  underline:
    'border-[var(--text-body)] bg-transparent text-[var(--text-body)] hover-hover:bg-transparent!',
}

/**
 * A tab held in a multi-selection that is not the one on screen. `floating`
 * follows the platform's quiet tabs: bare is transparent, hover and a held
 * selection share the quiet tint (`--surface-hover` / `--surface-4`), and the
 * active tab is the `--surface-active` step above them, so the tab on screen
 * always reads strongest.
 */
const TAB_SELECTED: Record<TabStripVariant, string> = {
  floating: 'bg-[var(--surface-4)]',
  underline: 'text-[var(--text-body)]',
}

/** Whether a tab draws no shape of its own, and so needs dividing from its neighbour. */
function isBareTab(tab: TabStripItem | undefined): boolean {
  return Boolean(tab) && !tab?.active && !tab?.selected
}

/** One tab in a {@link TabStrip}. */
export interface TabStripItem {
  id: string
  title: string
  /**
   * Leading glyph. The caller owns what this is — a favicon, a spinner, a
   * status icon — because only it knows what the tab represents.
   */
  icon?: ReactNode
  active?: boolean
  /**
   * Pinned tabs render icon-only and cannot be closed. Ordering them first is
   * the caller's job, since only it knows the underlying list.
   */
  pinned?: boolean
  /**
   * Belongs to a multi-tab selection without being the tab on screen. Renders
   * as a secondary highlight on `--surface-active` — the token the app already
   * uses for a selected row — so it never competes with the active tab, which
   * stays the only one merged into the surface below.
   */
  selected?: boolean
  /**
   * Fuller detail for the hover tooltip — a path the label abbreviates, the
   * command a tab is running. Shown whenever present, not only when the label
   * is clipped: it says something the tab cannot, so there is always a reason
   * to hover. Without it the tooltip falls back to the title, and only appears
   * when the title is actually cut off.
   */
  tooltip?: string
  /** Shows that background work is happening in a tab the user is not viewing. */
  attention?: boolean
}

/** Handed to {@link TabStripBaseProps.onTabDragStart} to shape the gesture it starts. */
export interface TabStripDragContext {
  /**
   * Declares that this gesture is not a reorder — a drag carrying a whole
   * multi-tab selection out of the strip, say. The strip drops its own drag
   * tracking, so no drop indicator, no edge auto-scroll and no `onReorder`
   * follow.
   */
  preventReorder: () => void
}

/**
 * How the tabs are drawn.
 *
 * - `floating` — only the active tab carries a shape; the rest are bare labels
 *   divided by a hairline. For a panel header above content it does not own,
 *   such as the chat resource panel and the browser chrome.
 * - `underline` — bare labels with a bottom rule under the active one, for
 *   content navigation such as dashboard sections.
 */
type TabStripVariant = 'floating' | 'underline'

/** How a tab selection was initiated. */
export type TabStripSelectionSource = 'pointer' | 'keyboard'

/**
 * The new-tab slot holds either the built-in button or a caller's own control,
 * never both — a supplied control owns its own action, so `onNew` is not
 * merely ignored alongside it, it is rejected.
 */
type TabStripNewTabProps =
  | {
      /** Omit to hide the new-tab button. */
      onNew?: () => void
      newTabControl?: never
    }
  | {
      /**
       * Replaces the built-in new-tab button for a strip whose "new" action opens
       * a menu rather than acting on click. It takes the same slot, so it keeps
       * its place beside the last tab and inside the wheel-scroll region.
       */
      newTabControl: ReactNode
      onNew?: never
    }

export type TabStripProps = TabStripBaseProps & TabStripNewTabProps

interface TabStripBaseProps {
  tabs: TabStripItem[]
  /**
   * The originating click is forwarded so a caller can layer modifier
   * behaviour — shift for a range, cmd/ctrl to toggle — over plain selection.
   */
  onSelect: (
    id: string,
    source?: TabStripSelectionSource,
    event?: ReactMouseEvent<HTMLButtonElement>
  ) => void
  /** Omit to make tabs uncloseable. Never offered for a pinned tab. */
  onClose?: (id: string) => void
  /** Enables drag reordering. Receives the tab's final index. */
  onReorder?: (id: string, targetIndex: number) => void
  /**
   * Called as a tab starts being dragged, to add whatever that tab means
   * outside the strip to the drag. Supplying it also makes tabs draggable in a
   * strip that cannot be reordered.
   *
   * The `drag` handle lets it declare that the gesture is not a reorder at all;
   * see {@link TabStripDragContext.preventReorder}.
   */
  onTabDragStart?: (
    event: ReactDragEvent<HTMLDivElement>,
    id: string,
    drag: TabStripDragContext
  ) => void
  /** In-flow controls pinned to the far end; use `TabStripAction` for icon actions. */
  endActions?: ReactNode
  /** What the tabs switch between, for assistive tech ("Resources", "Browser tabs"). */
  label?: string
  /**
   * Prefix of every tab's element id, so the content the tabs control can name the active tab
   * with {@link tabStripTabId}. Defaults to a generated one.
   */
  idPrefix?: string
  /** Id of the `tabpanel` the tabs control; each tab points at it with `aria-controls`. */
  panelId?: string
  /** Defaults to `floating`. See {@link TabStripVariant}. */
  variant?: TabStripVariant
  /** Larger labels and targets for content navigation, such as dashboard sections. */
  size?: 'default' | 'large'
  /** Draw the strip's bottom rule and separators between floating tabs. Defaults to true. */
  dividers?: boolean
  /**
   * Merged onto the strip root. Intended for the geometry custom properties
   * below rather than for competing utility classes, so a caller that owns the
   * surrounding header can size the strip without fighting its base classes:
   *
   * - `--tab-strip-height` (default `34px`) — the strip's own height.
   * - `--tab-strip-band` (default `30px`) — the height of the tabs and the
   *   controls beside them, which is the band an overlaid control must match.
   * - `--tab-strip-inline-start` / `--tab-strip-inline-end` (default `8px`).
   * - `--tab-strip-max-tab-width` (default `200px`) — the width a tab's label
   *   ellipsizes at.
   */
  className?: string
}

/** Element id of a tab in a strip given `idPrefix`, for the controlled panel's `aria-labelledby`. */
export function tabStripTabId(idPrefix: string, tabId: string): string {
  return `${idPrefix}-${encodeURIComponent(tabId)}`
}

/**
 * Selector matching a tab's outer element. Part of the strip's API: a caller
 * building its own drag image needs the real, laid-out nodes to snapshot, and
 * this keeps it from hardcoding the attribute.
 */
export function tabStripItemSelector(id: string): string {
  return `[data-tab-strip-item="${CSS.escape(id)}"]`
}

/**
 * Resolves a drop gap to a final index, or null when the move is a no-op.
 *
 * Pinned tabs occupy a leading partition: a pinned tab cannot be dragged past
 * the boundary and an unpinned one cannot be dragged before it, so dropping
 * across it clamps rather than reorders.
 */
export function tabDropIndex(
  tabs: TabStripItem[],
  draggedId: string,
  gapIndex: number
): number | null {
  const fromIndex = tabs.findIndex((tab) => tab.id === draggedId)
  if (fromIndex < 0 || !Number.isFinite(gapIndex)) return null

  const pinnedCount = tabs.filter((tab) => tab.pinned).length
  const dragged = tabs[fromIndex]
  const minGapIndex = dragged.pinned ? 0 : pinnedCount
  const maxGapIndex = dragged.pinned ? pinnedCount : tabs.length
  const boundedGapIndex = Math.max(minGapIndex, Math.min(maxGapIndex, Math.trunc(gapIndex)))
  const targetIndex = boundedGapIndex > fromIndex ? boundedGapIndex - 1 : boundedGapIndex
  return targetIndex === fromIndex ? null : targetIndex
}

interface TabProps {
  buttonId: string
  panelId?: string
  tab: TabStripItem
  variant: TabStripVariant
  /**
   * Draws the hairline that separates two adjacent bare tabs in the `floating`
   * variant. Suppressed next to a tab that has a shape of its own, since the
   * shape already does the dividing.
   */
  showDivider: boolean
  /**
   * The tab is cut by the scroller's left or right edge. Its icon (start) and
   * close button would otherwise poke out of the edge fade as an orphaned "›"
   * or "×", so they hide until the tab scrolls fully into view.
   */
  clippedStart: boolean
  clippedEnd: boolean
  onSelect: (
    id: string,
    source?: TabStripSelectionSource,
    event?: ReactMouseEvent<HTMLButtonElement>
  ) => void
  onClose?: (id: string) => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>, id: string) => void
  draggable: boolean
  dragging: boolean
  focusable: boolean
  showDropBefore: boolean
  showDropAfter: boolean
  reduceMotion: boolean
  onDragStart: (event: ReactDragEvent<HTMLDivElement>, id: string) => void
  onDragEnd: () => void
}

const Tab = forwardRef<HTMLDivElement, TabProps>(function Tab(
  {
    buttonId,
    panelId,
    tab,
    variant,
    showDivider,
    clippedStart,
    clippedEnd,
    onSelect,
    onClose,
    onKeyDown,
    draggable,
    dragging,
    focusable,
    showDropBefore,
    showDropAfter,
    reduceMotion,
    onDragStart,
    onDragEnd,
  },
  ref
) {
  const closeable = Boolean(onClose) && !tab.pinned

  const tabButton = (
    <Button
      id={buttonId}
      type='button'
      variant='quiet'
      size='sm'
      role='tab'
      aria-selected={Boolean(tab.active)}
      aria-controls={panelId}
      aria-keyshortcuts={closeable ? 'Delete' : undefined}
      aria-label={
        tab.attention && !tab.active
          ? `${tab.title}, background activity`
          : tab.pinned
            ? tab.title
            : undefined
      }
      data-tab-strip-button={tab.id}
      tabIndex={focusable ? 0 : -1}
      className={cn(
        'h-[var(--tab-strip-band,30px)] w-full bg-transparent py-0 text-[var(--text-body)] select-none',
        variant === 'floating' ? 'text-control' : 'text-caption',
        tab.pinned
          ? 'justify-center px-0'
          : cn(
              'justify-start gap-2',
              variant === 'floating' ? 'px-2.5' : 'px-2',
              tab.icon && (variant === 'floating' ? 'pl-2' : 'pl-1.5')
            ),
        closeable && (variant === 'floating' ? 'pr-7.5' : 'pr-8'),
        closeable &&
          (variant === 'floating' || (tab.attention && !tab.active)) &&
          '[@media(any-pointer:coarse)]:pr-15.5 [@media(hover:none)]:pr-15.5',
        TAB_SHAPE[variant],
        tab.selected && !tab.active && TAB_SELECTED[variant],
        tab.active && 'relative z-10',
        tab.active && TAB_ACTIVE[variant],
        tab.active && forcedColorsSelectedClass
      )}
      onClick={(event) => onSelect(tab.id, 'pointer', event)}
      onKeyDown={(event) => onKeyDown(event, tab.id)}
    >
      {tab.icon && (
        <span className={cn('flex shrink-0', clippedStart && 'invisible')}>{tab.icon}</span>
      )}
      {!tab.pinned && (
        <span className='min-w-0 flex-1 text-left select-none'>
          <OverflowText
            label={tab.title}
            focusTarget='nearest-interactive'
            tooltipEnabled={!tab.tooltip}
            className={cn(
              closeable &&
                !tab.active &&
                !tab.attention &&
                'w-[calc(100%_+_24px)] group-focus-within/row-actions:w-full group-hover/row-actions:w-full [@media(any-pointer:coarse)]:w-full [@media(hover:none)]:w-full'
            )}
          />
        </span>
      )}
      {tab.attention && !tab.active && !closeable && (
        <span
          className={cn(
            'shrink-0 rounded-full bg-[var(--brand-blue)] forced-colors:bg-[CanvasText]',
            variant === 'floating' ? 'size-2' : 'size-1.5',
            tab.pinned && 'absolute right-1 bottom-1'
          )}
          aria-hidden='true'
        />
      )}
    </Button>
  )

  return (
    <motion.div
      ref={ref}
      initial={reduceMotion ? false : { opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={reduceMotion ? undefined : { opacity: 0, scale: 0.98 }}
      transition={TAB_TRANSITION}
      className={cn(
        'group relative select-none',
        rowActionsGroupClass,
        tab.pinned ? 'w-8.5 max-w-8.5 min-w-8.5 flex-none' : TAB_WIDTH[variant],
        variant === 'floating' &&
          closeable &&
          '[@media(any-pointer:coarse)]:min-w-36 [@media(hover:none)]:min-w-36',
        dragging && 'opacity-30'
      )}
      data-tab-strip-item={tab.id}
      draggable={draggable}
      onDragStartCapture={(event) => onDragStart(event, tab.id)}
      onDragEndCapture={onDragEnd}
      onAuxClick={(event) => {
        if (event.button !== 1 || !closeable) return
        event.preventDefault()
        onClose?.(tab.id)
      }}
    >
      {showDivider && (
        <div className='pointer-events-none absolute top-1/2 -left-1 h-4 w-px -translate-y-1/2 bg-[var(--border)]' />
      )}
      {showDropBefore && (
        <div
          className={cn(
            'pointer-events-none absolute top-1/2 left-0 z-30 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full',
            variant === 'floating' ? 'bg-[var(--brand-blue)]' : 'bg-[var(--text-subtle)]'
          )}
        />
      )}
      {showDropAfter && (
        <div
          className={cn(
            'pointer-events-none absolute top-1/2 right-0 z-30 h-4 w-0.5 translate-x-1/2 -translate-y-1/2 rounded-full',
            variant === 'floating' ? 'bg-[var(--brand-blue)]' : 'bg-[var(--text-subtle)]'
          )}
        />
      )}
      {tab.tooltip || tab.pinned ? (
        <Tooltip.Root>
          <Tooltip.Trigger asChild>{tabButton}</Tooltip.Trigger>
          <Tooltip.Content>{tab.tooltip || tab.title}</Tooltip.Content>
        </Tooltip.Root>
      ) : (
        tabButton
      )}
      {closeable && (
        <RowActions
          open={tab.active}
          indicator={
            tab.attention && !tab.active ? (
              <span
                className={cn(
                  'rounded-full bg-[var(--brand-blue)] forced-colors:bg-[CanvasText]',
                  variant === 'floating' ? 'size-2' : 'size-1.5'
                )}
                aria-hidden='true'
              />
            ) : undefined
          }
          className={cn(
            'absolute top-1/2 right-0.5 z-20 -translate-y-1/2',
            (clippedStart || clippedEnd) && 'invisible'
          )}
        >
          <Button
            type='button'
            variant='ghost'
            size='icon-sm'
            aria-label={`Close ${tab.title}`}
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation()
              onClose?.(tab.id)
            }}
          >
            <X className='size-4' />
          </Button>
        </RowActions>
      )}
    </motion.div>
  )
})

/**
 * Chrome-style tab strip, shared by every panel that hosts multiple live
 * surfaces (the agent browser's pages, the agent terminal's shells).
 *
 * The strip owns interaction — selection, closing, drag reordering, the
 * new-tab affordance, tooltips on clipped titles — and nothing about what a tab
 * contains. Callers map their own state onto {@link TabStripItem} and supply
 * the icon, which is why a favicon and a spinning shell indicator can share
 * one component.
 *
 * The tablist owns only tabs so adjacent close buttons remain separate
 * accessible controls while sharing each tab's visual geometry.
 */
export function TabStrip({
  tabs,
  size = 'default',
  onSelect,
  onClose,
  onNew,
  onReorder,
  onTabDragStart,
  newTabControl,
  endActions,
  label = 'Tabs',
  idPrefix,
  panelId,
  variant = 'floating',
  dividers = true,
  className,
}: TabStripProps) {
  const generatedId = useId()
  const stripId = idPrefix ?? generatedId
  const stripRef = useRef<HTMLDivElement>(null)
  const scrollNodeRef = useRef<HTMLDivElement>(null)
  const draggedIdRef = useRef<string | null>(null)
  const dropTargetIndexRef = useRef<number | null>(null)
  const autoScrollRafRef = useRef<number | null>(null)
  const autoScrollDirectionRef = useRef(0)
  const revealScrollRef = useRef<AnimationPlaybackControls | null>(null)
  const revealScrollLeftRef = useRef(0)
  const focusedTabRef = useRef<{
    id: string
    element: HTMLButtonElement
    index: number
  } | null>(null)
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)
  const [clippedStartId, setClippedStartId] = useState<string | null>(null)
  const [clippedEndId, setClippedEndId] = useState<string | null>(null)
  const reduceMotion = useReducedMotion() ?? false
  const reorderable = Boolean(onReorder)
  const pinnedTabs = useMemo(() => tabs.filter((tab) => tab.pinned), [tabs])
  const regularTabs = useMemo(() => tabs.filter((tab) => !tab.pinned), [tabs])
  const activeRegularId = regularTabs.find((tab) => tab.active)?.id ?? null
  const regularTabOrder = regularTabs.map((tab) => tab.id).join('\u0000')
  const activeIndex = tabs.findIndex((tab) => tab.active)
  // Floating tabs without dividers sit 4px apart, as Paper's panel header does, and the + 4px
  // after them; a hairline divider needs 8px to stand centred between two tabs.
  const tabGap = variant === 'floating' && !dividers ? 'gap-1' : 'gap-2'

  const updateOverflow = useCallback(() => {
    const node = scrollNodeRef.current
    if (!node) {
      setCanScrollLeft(false)
      setCanScrollRight(false)
      setClippedStartId(null)
      setClippedEndId(null)
      return
    }
    const maxScrollLeft = Math.max(0, node.scrollWidth - node.clientWidth)
    setCanScrollLeft(node.scrollLeft > 1)
    setCanScrollRight(node.scrollLeft < maxScrollLeft - 1)
    const nodeRect = node.getBoundingClientRect()
    let startId: string | null = null
    let endId: string | null = null
    for (const element of node.querySelectorAll<HTMLElement>('[data-tab-strip-item]')) {
      const rect = element.getBoundingClientRect()
      if (rect.left < nodeRect.left - 1 && rect.right > nodeRect.left + 1) {
        startId = element.dataset.tabStripItem ?? null
      }
      if (rect.left < nodeRect.right - 1 && rect.right > nodeRect.right + 1) {
        endId = element.dataset.tabStripItem ?? null
      }
    }
    setClippedStartId(startId)
    setClippedEndId(endId)
  }, [])

  const stopRevealScroll = useCallback(() => {
    revealScrollRef.current?.stop()
    revealScrollRef.current = null
  }, [])

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) cancelAnimationFrame(autoScrollRafRef.current)
    autoScrollRafRef.current = null
    autoScrollDirectionRef.current = 0
  }, [])

  const resetDrag = useCallback(() => {
    stopAutoScroll()
    draggedIdRef.current = null
    dropTargetIndexRef.current = null
    setDraggedId(null)
    setDropTargetIndex(null)
  }, [stopAutoScroll])

  useEffect(() => resetDrag, [resetDrag])

  const revealActiveTab = useCallback(() => {
    const node = scrollNodeRef.current
    if (!node || !activeRegularId) return
    // Stopped before any early return, so a reveal still in flight toward a
    // previous tab cannot scroll an already-visible active tab away.
    stopRevealScroll()
    const element = Array.from(node.querySelectorAll<HTMLElement>('[data-tab-strip-item]')).find(
      (candidate) => candidate.dataset.tabStripItem === activeRegularId
    )
    if (!element) return
    const tabRect = element.getBoundingClientRect()
    const nodeRect = node.getBoundingClientRect()
    const tabLeft = tabRect.left - nodeRect.left + node.scrollLeft
    const tabRight = tabLeft + tabRect.width
    /** Keep the active tab clear of the canonical scroll fade. */
    const viewLeft = node.scrollLeft + SCROLL_FADE_BAND_PX
    const viewRight = node.scrollLeft + node.clientWidth - SCROLL_FADE_BAND_PX
    const maxScrollLeft = Math.max(0, node.scrollWidth - node.clientWidth)
    const target =
      tabLeft < viewLeft
        ? tabLeft - SCROLL_FADE_BAND_PX
        : tabRight > viewRight
          ? tabRight - node.clientWidth + SCROLL_FADE_BAND_PX
          : null
    if (target === null) return
    // The clamp is what lets the first and last tabs sit flush: there is no
    // gradient at a scroll extreme, so no margin is needed to clear one.
    const nextLeft = Math.max(0, Math.min(maxScrollLeft, target))
    if (Math.abs(nextLeft - node.scrollLeft) < 1) return
    if (reduceMotion) {
      node.scrollLeft = nextLeft
      return
    }
    revealScrollRef.current = animate(node.scrollLeft, nextLeft, {
      ...REVEAL_SCROLL_TRANSITION,
      onUpdate: (left) => {
        revealScrollLeftRef.current = left
        node.scrollLeft = left
      },
    })
  }, [activeRegularId, regularTabOrder, reduceMotion, stopRevealScroll])

  useEffect(() => stopRevealScroll, [stopRevealScroll])

  useLayoutEffect(() => {
    revealActiveTab()
  }, [revealActiveTab])

  useLayoutEffect(() => {
    const node = scrollNodeRef.current
    if (!node) return
    const updateLayout = () => {
      updateOverflow()
      revealActiveTab()
    }
    updateLayout()
    const handleScroll = () => {
      updateOverflow()
      // A position the reveal did not set means touch, the scrollbar, or the
      // keyboard took over scrolling, so the reveal yields to it.
      if (revealScrollRef.current && Math.abs(node.scrollLeft - revealScrollLeftRef.current) > 1) {
        stopRevealScroll()
      }
    }
    node.addEventListener('scroll', handleScroll, { passive: true })
    if (typeof ResizeObserver === 'undefined') {
      return () => node.removeEventListener('scroll', handleScroll)
    }
    // The tabs too, not only the row: a title that loads after its tab opens widens the
    // content without resizing the row, and the edge fade and the reveal must follow it.
    const observer = new ResizeObserver(updateLayout)
    observer.observe(node)
    for (const tab of node.children) observer.observe(tab)
    return () => {
      observer.disconnect()
      node.removeEventListener('scroll', handleScroll)
    }
  }, [regularTabs.length, revealActiveTab, stopRevealScroll, updateOverflow])

  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const handleWheel = (event: WheelEvent) => {
      const node = scrollNodeRef.current
      if (!node) return
      const next = horizontalWheelPosition(
        node.scrollLeft,
        node.scrollWidth,
        node.clientWidth,
        event.deltaX,
        event.deltaY
      )
      if (next === null) return
      stopRevealScroll()
      node.scrollLeft = next
      updateOverflow()
      event.preventDefault()
    }
    strip.addEventListener('wheel', handleWheel, { passive: false })
    return () => strip.removeEventListener('wheel', handleWheel)
  }, [stopRevealScroll, updateOverflow])

  const handleDragStart = useCallback(
    (event: ReactDragEvent<HTMLDivElement>, id: string) => {
      if (!reorderable && !onTabDragStart) {
        event.preventDefault()
        return
      }
      if (reorderable) {
        draggedIdRef.current = id
        setDraggedId(id)
        // `move` while the tab can also be dropped elsewhere would forbid the
        // copy that dropping outside the strip is; the owner widens it below.
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', id)
      }
      // The strip knows about ordering and nothing else. Anything a tab means
      // outside it — the page it holds, the shell it runs — belongs to whoever
      // owns the tabs, so they attach it, and they may decline the reorder the
      // strip just started tracking.
      let reorderPrevented = false
      onTabDragStart?.(event, id, {
        preventReorder: () => {
          reorderPrevented = true
        },
      })
      if (reorderPrevented) {
        draggedIdRef.current = null
        setDraggedId(null)
      }
    },
    [reorderable, onTabDragStart]
  )

  const startEdgeScroll = useCallback(
    (clientX: number) => {
      const node = scrollNodeRef.current
      if (!node) return
      const dragged = tabs.find((tab) => tab.id === draggedIdRef.current)
      if (dragged?.pinned) {
        stopAutoScroll()
        return
      }
      const rect = node.getBoundingClientRect()
      const direction =
        clientX < rect.left + DRAG_EDGE_ZONE ? -1 : clientX > rect.right - DRAG_EDGE_ZONE ? 1 : 0
      if (direction !== 0 && autoScrollDirectionRef.current === direction) return
      stopAutoScroll()
      if (direction === 0) return
      autoScrollDirectionRef.current = direction
      stopRevealScroll()
      const tick = () => {
        const before = node.scrollLeft
        node.scrollLeft += direction * DRAG_SCROLL_SPEED
        updateOverflow()
        if (node.scrollLeft === before) {
          autoScrollRafRef.current = null
          autoScrollDirectionRef.current = 0
          return
        }
        autoScrollRafRef.current = requestAnimationFrame(tick)
      }
      autoScrollRafRef.current = requestAnimationFrame(tick)
    },
    [stopAutoScroll, stopRevealScroll, tabs, updateOverflow]
  )

  const handleDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      const id = draggedIdRef.current
      if (!reorderable || !id) return
      event.preventDefault()
      const strip = stripRef.current
      if (!strip) return
      const elements = Array.from(strip.querySelectorAll<HTMLElement>('[data-tab-strip-item]'))
      const gapIndex = elements.findIndex((element) => {
        const rect = element.getBoundingClientRect()
        return event.clientX < rect.left + rect.width / 2
      })
      const resolvedGapIndex = gapIndex < 0 ? elements.length : gapIndex
      const targetIndex = tabDropIndex(tabs, id, resolvedGapIndex)
      event.dataTransfer.dropEffect = targetIndex === null ? 'none' : 'move'
      dropTargetIndexRef.current = targetIndex
      setDropTargetIndex(targetIndex)
      startEdgeScroll(event.clientX)
    },
    [reorderable, startEdgeScroll, tabs]
  )

  const handleDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      event.preventDefault()
      const id = draggedIdRef.current
      const targetIndex = dropTargetIndexRef.current
      if (id && targetIndex !== null) onReorder?.(id, targetIndex)
      resetDrag()
    },
    [onReorder, resetDrag]
  )

  const draggedIndex = tabs.findIndex((tab) => tab.id === draggedId)

  const focusTab = useCallback((id: string) => {
    const strip = stripRef.current
    const button = strip
      ? Array.from(strip.querySelectorAll<HTMLButtonElement>('[data-tab-strip-button]')).find(
          (candidate) => candidate.dataset.tabStripButton === id
        )
      : null
    button?.focus()
  }, [])

  /** Restore keyboard focus only after the owner commits a close, including multi-tab closes. */
  useLayoutEffect(() => {
    const focusedTab = focusedTabRef.current
    if (!focusedTab || tabs.some((tab) => tab.id === focusedTab.id)) return
    focusedTabRef.current = null
    const focused = document.activeElement
    if (focused !== focusedTab.element && focused !== document.body) return
    const nextTab =
      tabs.find((tab) => tab.active) ?? tabs[Math.min(focusedTab.index, tabs.length - 1)]
    if (nextTab) focusTab(nextTab.id)
  }, [tabs, focusTab])

  const handleTabKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, id: string) => {
      const index = tabs.findIndex((tab) => tab.id === id)
      if (index < 0) return
      let target: TabStripItem | undefined
      switch (event.key) {
        case 'ArrowLeft':
          target = tabs[(index - 1 + tabs.length) % tabs.length]
          break
        case 'ArrowRight':
          target = tabs[(index + 1) % tabs.length]
          break
        case 'Home':
          target = tabs[0]
          break
        case 'End':
          target = tabs[tabs.length - 1]
          break
        case 'Delete':
          if (onClose && !tabs[index].pinned) {
            event.preventDefault()
            onClose(id)
          }
          return
        default:
          return
      }
      if (!target) return
      event.preventDefault()
      onSelect(target.id, 'keyboard')
      focusTab(target.id)
    },
    [focusTab, onClose, onSelect, tabs]
  )

  // Called as a `map` callback, so `lane` is whichever of the two rows — pinned
  // or regular — is being rendered. The neighbour has to come from that lane
  // rather than from `tabs`: the rows are separate containers, so a tab's
  // predecessor in the combined list may not be the one beside it on screen, and
  // the first tab in a lane has no on-screen predecessor at all.
  const renderTab = (tab: TabStripItem, laneIndex: number, lane: TabStripItem[]) => {
    const index = tabs.findIndex((candidate) => candidate.id === tab.id)
    // A hairline stands between two adjacent bare tabs only. A tab that carries
    // a shape — the active one, or one held in a multi-selection — already
    // separates itself, and doubling up reads as a seam.
    const previous = lane[laneIndex - 1]
    return (
      <Tab
        key={tab.id}
        buttonId={tabStripTabId(stripId, tab.id)}
        panelId={panelId}
        tab={tab}
        variant={variant}
        showDivider={dividers && variant === 'floating' && isBareTab(tab) && isBareTab(previous)}
        clippedStart={clippedStartId === tab.id}
        clippedEnd={clippedEndId === tab.id}
        draggable={reorderable || Boolean(onTabDragStart)}
        dragging={draggedId === tab.id}
        focusable={tab.active || (activeIndex < 0 && index === 0)}
        showDropBefore={dropTargetIndex === index && draggedIndex >= 0 && draggedIndex > index}
        showDropAfter={dropTargetIndex === index && draggedIndex >= 0 && draggedIndex < index}
        reduceMotion={reduceMotion}
        onSelect={onSelect}
        {...(onClose ? { onClose } : {})}
        onKeyDown={handleTabKeyDown}
        onDragStart={handleDragStart}
        onDragEnd={resetDrag}
      />
    )
  }

  return (
    <div
      ref={stripRef}
      data-tab-strip
      onFocusCapture={(event) => {
        const target = event.target
        const id = target instanceof HTMLButtonElement ? target.dataset.tabStripButton : undefined
        const index = tabs.findIndex((tab) => tab.id === id)
        focusedTabRef.current =
          target instanceof HTMLButtonElement && id !== undefined && index >= 0
            ? { id, element: target, index }
            : null
      }}
      onBlurCapture={(event) => {
        if (event.relatedTarget !== null) focusedTabRef.current = null
      }}
      // Geometry reads from custom properties with defaults baked into the
      // `var()` calls, so a caller resizes the strip by setting a property
      // rather than by passing a utility class that has to out-merge this one.
      className={cn(
        'flex h-[var(--tab-strip-height,34px)] shrink-0 bg-transparent pr-[var(--tab-strip-inline-end,8px)] pl-[var(--tab-strip-inline-start,8px)] select-none',
        variant === 'floating' && dividers ? 'gap-0.5' : 'gap-1',
        size === 'large' && '[--tab-strip-band:42px] [&_[data-tab-strip-button]]:text-md',
        size === 'large' && '[--tab-strip-height:42px]',
        dividers && 'border-b border-[var(--border)]',
        'items-center',
        className
      )}
      onDragOver={handleDragOver}
      onDragLeave={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        ) {
          return
        }
        stopAutoScroll()
        dropTargetIndexRef.current = null
        setDropTargetIndex(null)
      }}
      onDrop={handleDrop}
    >
      {/*
        The row is sized by its tabs rather than filling the strip, so the new-tab
        button that follows sits beside the last tab instead of against the far
        edge. Once the tabs no longer fit, the row shrinks (min-w-0 permits it)
        and scrolls horizontally instead of growing, which pins the button back
        at the right edge rather than pushing it out of view.
      */}
      {tabs.length > 0 && (
        <div
          role='tablist'
          aria-label={label}
          aria-owns={[...pinnedTabs, ...regularTabs]
            .map((tab) => tabStripTabId(stripId, tab.id))
            .join(' ')}
          className='sr-only'
        />
      )}
      <div className={cn('flex min-w-0 shrink items-center', tabGap)}>
        {pinnedTabs.length > 0 && (
          <div className={cn('flex shrink-0 items-center', tabGap)}>
            <AnimatePresence initial={false} mode='popLayout'>
              {pinnedTabs.map(renderTab)}
            </AnimatePresence>
          </div>
        )}
        <div className='flex min-w-0 shrink'>
          <div
            ref={scrollNodeRef}
            {...scrollFadeAttributes({ left: canScrollLeft, right: canScrollRight })}
            className={cn(
              'flex min-w-0 shrink [scrollbar-width:none] items-center overflow-x-auto select-none [&::-webkit-scrollbar]:hidden',
              TOUCH_SCROLLER_REACH,
              tabGap,
              scrollFadeXClass
            )}
          >
            <AnimatePresence initial={false} mode='popLayout'>
              {regularTabs.map(renderTab)}
            </AnimatePresence>
          </div>
        </div>
      </div>
      {/* Both slots sit in the tab row's band so whatever fills them lines up
          with the tabs rather than with the taller strip box. */}
      {newTabControl ? (
        <div className='flex h-[var(--tab-strip-band,30px)] shrink-0 items-center'>
          {newTabControl}
        </div>
      ) : onNew ? (
        <TabStripAction variant='ghost' aria-label='New tab' onClick={onNew}>
          <Plus className='size-4' />
        </TabStripAction>
      ) : null}
      {endActions && (
        <div className='ml-auto flex h-[var(--tab-strip-band,30px)] shrink-0 items-center gap-1'>
          {endActions}
        </div>
      )}
    </div>
  )
}
