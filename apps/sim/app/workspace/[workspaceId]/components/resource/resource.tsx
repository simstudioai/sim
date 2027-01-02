'use client'
import {
  createContext,
  type CSSProperties,
  type DragEvent,
  memo,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  Button,
  cellIconNodeClass,
  Checkbox,
  Chip,
  chipActiveSurfaceClass,
  chipContentGap,
  chipContentLabelClass,
  chipDropTargetSurfaceClass,
  chipHoverSurfaceClass,
  cn,
  EmptyLine,
  focusRingClass,
  isOverlayOpen,
  scrollFadeAttributes,
  scrollFadeClass,
  Spinner,
} from '@sim/emcn'
import { ChevronLeft, ChevronRight, MoreHorizontal, Pin } from '@sim/emcn/icons'
import { useVirtualizer } from '@tanstack/react-virtual'
import { InlineRenameInput } from '@/app/workspace/[workspaceId]/components/inline-rename-input'
import { FloatingOverflowText } from '@/app/workspace/[workspaceId]/components/resource/components/floating-overflow-text'
import type { BreadcrumbDropConfig } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import { ResourceHeader } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import {
  ResourceOptions,
  ResourceResultCountContext,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { SearchHighlight } from '@/app/workspace/[workspaceId]/components/search-highlight/search-highlight'
import { useLoadMoreSentinel } from '@/hooks/use-load-more-sentinel'

export interface ResourceColumn {
  id: string
  header: string
  widthMultiplier?: number
  /**
   * When the column gives way as the table narrows: lower drops first, and columns sharing an
   * order drop together. A column without one never drops, and neither does the first.
   */
  dropOrder?: number
  /** `end` right-aligns the header and cells in tabular figures: every number column (sizes, counts, tokens, cost, duration). */
  align?: 'end'
}

interface ResourceCellEditing {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
  /**
   * Makes the rename field read-only while the save is in flight. Threaded from
   * `useInlineRename`'s `isSaving`.
   */
  saving?: boolean
}

export interface ResourceCell {
  icon?: ReactNode
  label?: string | null
  content?: ReactNode
  /**
   * When set, the cell renders an inline rename field inside the canonical cell
   * chrome (icon + {@link InlineRenameInput}). Consumers pass structured handlers
   * instead of hand-rolling a `content` node, so every rename cell matches the
   * resting cell exactly (same gap, weight, icon size).
   */
  editing?: ResourceCellEditing
  /**
   * Marks the row as pinned. Renders a small non-interactive glyph after the label — pinned
   * rows sort to the top of every list, and without an indicator that ordering reads as
   * arbitrary. Pinning itself is an action on the row's context menu, deliberately not a
   * hover button here.
   *
   * Honoured only on the plain label cell: a cell rendering custom `content` owns its own
   * layout, and the rename field replaces the label entirely while it is open.
   */
  pinned?: boolean
  /**
   * Find term to tint inside the label (Cmd/Ctrl+F match). Honoured only on the
   * plain label cell, like `pinned` — a `content` cell owns its own rendering
   * and the rename field replaces the label while open.
   */
  highlight?: string
}

export interface ResourceRow {
  id: string
  cells: Record<string, ResourceCell>
}

export interface SelectableConfig {
  selectedIds: Set<string>
  onSelectRow: (id: string, checked: boolean, shiftKey?: boolean) => void
  onSelectAll: (checked: boolean) => void
  isAllSelected: boolean
  disabled?: boolean
}

/**
 * Drop onto the list body, which files into the folder currently open.
 *
 * Rows alone are not enough: a drag that spring-opens into an empty folder has nothing to land
 * on, so without this the gesture dead-ends and the item cannot be moved there at all.
 */
interface BodyDropConfig {
  /** The drag is over the body and releasing would move something. */
  isActive: boolean
  onDragOver: (e: DragEvent<HTMLDivElement>) => void
  onDragLeave: (e: DragEvent<HTMLDivElement>) => void
  onDrop: (e: DragEvent<HTMLDivElement>) => void
}

export interface RowDragDropConfig {
  activeDropTargetId?: string | null
  draggedRowIds?: Set<string>
  isAnyDragActive?: boolean
  isRowDraggable?: (rowId: string) => boolean
  isRowDropTarget?: (rowId: string) => boolean
  onDragStart?: (e: DragEvent<HTMLDivElement>, rowId: string) => void
  onDragOver?: (e: DragEvent<HTMLDivElement>, rowId: string) => void
  onDragLeave?: (e: DragEvent<HTMLDivElement>, rowId: string) => void
  onDrop?: (e: DragEvent<HTMLDivElement>, rowId: string) => void
  onDragEnd?: (e: DragEvent<HTMLDivElement>, rowId: string) => void
  body?: BodyDropConfig
  /** Passed to `Resource.Header` so the breadcrumb can receive the same drag. */
  breadcrumb?: BreadcrumbDropConfig
}

export interface PaginationConfig {
  currentPage: number
  totalPages: number
  onPageChange: (page: number) => void
}

/**
 * Seed height (px) for each virtualized row before it is measured: the 40px row every
 * single-line cell renders. `measureElement` then corrects each row to its exact pixel
 * height after mount, so the estimate only affects pre-measure scroll math.
 */
const ROW_HEIGHT_ESTIMATE = 40 as const

/** Rows rendered above/below the viewport to avoid blank flashes on fast scroll. */
const ROW_OVERSCAN = 8 as const

const CHECKBOX_COLUMN_WIDTH = 16

/**
 * The table's inset from the pane edge. Rows carry `px-2` of their own, so cell text lands on
 * the page gutter while the hover fill reaches 8px past it, as in the design.
 */
const TABLE_INSET_CLASS = 'px-2 md:px-[calc(var(--spacing-page-inline)-0.5rem)]'

/**
 * The narrowest a column gets, so a cell keeps enough room to end in an ellipsis rather than a
 * clipped glyph. Once the columns can't all clear their floors, the table drops columns by
 * {@link ResourceColumn.dropOrder} instead of squashing them.
 */
const TABLE_FIRST_COLUMN_FLOOR = 180
/**
 * The first column's floor on a phone, where 180px plus the ⋯ lane would push the row past a
 * ~375px screen once every droppable column is gone. The table sets it under the media query
 * (see {@link FIRST_COLUMN_FLOOR_CLASS}).
 */
const TABLE_PHONE_FIRST_COLUMN_FLOOR = 120
const PHONE_QUERY = '(width < 768px)'
const FIRST_COLUMN_FLOOR_TRACK = `var(--resource-first-column-floor,${TABLE_FIRST_COLUMN_FLOOR}px)`
const FIRST_COLUMN_FLOOR_CLASS = 'max-md:[--resource-first-column-floor:120px]'
const TABLE_COLUMN_FLOOR = 104
/** `gap-x-4` and `px-2` of {@link GRID_ROW_CLASS} in rem, which the floors have to clear too. */
const TABLE_COLUMN_GAP_REM = 1
const TABLE_ROW_INSET_REM = 0.5
const NO_DROPPED_COLUMNS: readonly string[] = []

/** One row of the shared grid: the row inset and the column gap, header and body alike. */
const GRID_ROW_CLASS = 'grid gap-x-4 px-2'

/**
 * A row with a menu ends in a ⋯ lane on every row at every width: 32px with a pointer, 44px at
 * touch widths. The table sets the wider track only under the media query (see
 * {@link ROW_ACTIONS_LANE_CLASS}).
 */
const ROW_ACTIONS_TRACK = 'var(--resource-row-actions-track,2rem)'
const ROW_ACTIONS_LANE_CLASS =
  'max-md:[--resource-row-actions-track:2.75rem] pointer-coarse:[--resource-row-actions-track:2.75rem]'
const ROW_ACTIONS_LANE_WIDTH = 32
const ROW_ACTIONS_TOUCH_LANE_WIDTH = 44
const ROW_ACTIONS_TOUCH_LANE_QUERY = '(width < 768px), (pointer: coarse)'

/**
 * Builds the shared CSS grid track list for the header and every body row: the first column
 * weighs 2.5x the others (times each `widthMultiplier`), every column keeps a minimum width, and
 * the checkbox and the ⋯ lane, when present, are fixed tracks at the start and the end.
 */
function buildGridTemplateColumns(
  columns: readonly ResourceColumn[],
  hasCheckbox: boolean,
  hasRowActions: boolean
): string {
  const weights = columns.map(
    (col, colIdx) => (colIdx === 0 ? 2.5 : 1.0) * (col.widthMultiplier ?? 1)
  )
  const tracks = columns.map((_, colIdx) => {
    const floor = colIdx === 0 ? FIRST_COLUMN_FLOOR_TRACK : `${TABLE_COLUMN_FLOOR}px`
    return `minmax(${floor}, ${weights[colIdx]}fr)`
  })
  if (hasCheckbox) tracks.unshift(`${CHECKBOX_COLUMN_WIDTH}px`)
  if (hasRowActions) tracks.push(ROW_ACTIONS_TRACK)
  return tracks.join(' ')
}

/**
 * An end-aligned column that another column follows keeps a second gap after its figures, so a
 * number never sits against the next column's start-aligned text.
 */
function endColumnPadding(column: ResourceColumn, index: number, count: number) {
  return column.align === 'end' && index < count - 1 ? 'pr-4' : undefined
}

/**
 * The widths a row has besides its other columns' floors: the first column's floor, the leading
 * checkbox and the trailing ⋯ (its width).
 */
interface RowLanes {
  firstFloor: number
  checkbox: boolean
  actions: number
}

/** The width a row needs for `columns` at their floors, with its gaps, inset and lanes. */
function floorRowWidth(columns: readonly ResourceColumn[], lanes: RowLanes, rem: number) {
  const tracks = columns.length + (lanes.checkbox ? 1 : 0) + (lanes.actions ? 1 : 0)
  const floors =
    lanes.firstFloor +
    (columns.length - 1) * TABLE_COLUMN_FLOOR +
    (lanes.checkbox ? CHECKBOX_COLUMN_WIDTH : 0) +
    lanes.actions
  return floors + (tracks - 1) * TABLE_COLUMN_GAP_REM * rem + 2 * TABLE_ROW_INSET_REM * rem
}

/** The ids a row `room` wide drops: whole drop orders, lowest first, until the rest fit. */
function droppedColumnIds(
  columns: readonly ResourceColumn[],
  lanes: RowLanes,
  room: number,
  rem: number
): readonly string[] {
  const orders = [...new Set(columns.slice(1).flatMap((column) => column.dropOrder ?? []))].sort(
    (left, right) => left - right
  )
  let shown = columns
  for (const order of orders) {
    if (floorRowWidth(shown, lanes, rem) <= room) break
    shown = shown.filter((column, index) => index === 0 || column.dropOrder !== order)
  }
  if (shown.length === columns.length) return NO_DROPPED_COLUMNS
  return columns.filter((column) => !shown.includes(column)).map((column) => column.id)
}

/**
 * The columns that fit the scroll container's width, measured before the first paint and again
 * as it resizes. A render follows only when the dropped set changes, never per resized pixel.
 */
function useVisibleColumns(
  scrollRef: RefObject<HTMLDivElement | null>,
  tableRef: RefObject<HTMLDivElement | null>,
  columns: readonly ResourceColumn[],
  hasCheckbox: boolean,
  hasRowActions: boolean
): readonly ResourceColumn[] {
  const [dropped, setDropped] = useState(NO_DROPPED_COLUMNS)

  useLayoutEffect(() => {
    const scroller = scrollRef.current
    const table = tableRef.current
    const droppable = columns.slice(1).some((column) => column.dropOrder !== undefined)
    if (!droppable || !scroller || !table || typeof ResizeObserver === 'undefined') {
      setDropped(NO_DROPPED_COLUMNS)
      return
    }
    const measure = (width: number) => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      const tableStyle = getComputedStyle(table)
      const inset =
        Number.parseFloat(tableStyle.paddingLeft) + Number.parseFloat(tableStyle.paddingRight)
      const lanes = {
        firstFloor: window.matchMedia(PHONE_QUERY).matches
          ? TABLE_PHONE_FIRST_COLUMN_FLOOR
          : TABLE_FIRST_COLUMN_FLOOR,
        checkbox: hasCheckbox,
        actions: !hasRowActions
          ? 0
          : window.matchMedia(ROW_ACTIONS_TOUCH_LANE_QUERY).matches
            ? ROW_ACTIONS_TOUCH_LANE_WIDTH
            : ROW_ACTIONS_LANE_WIDTH,
      }
      const next = droppedColumnIds(columns, lanes, width - inset, rem)
      setDropped((current) => (current.join(' ') === next.join(' ') ? current : next))
    }
    measure(scroller.clientWidth)
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect.width))
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [scrollRef, tableRef, columns, hasCheckbox, hasRowActions])

  return useMemo(
    () =>
      dropped.length === 0 ? columns : columns.filter((column) => !dropped.includes(column.id)),
    [columns, dropped]
  )
}

/**
 * Caps the page's content (title, options and rows) at 1600px on a very wide window, by growing
 * the page gutter, so a row never stretches across a 2560px screen. The gutter grows instead of the
 * column narrowing, so the scroll region (its wheel area and scrollbar) and the panels that slide in
 * from the edge still span the page. `100%` resolves where the gutter is read, against that
 * element's containing block, so anything narrower than the cap (a side panel) keeps the plain 3rem
 * gutter. The chat resource panel applies it too, so its simpler bodies cap the same way.
 */
export const RESOURCE_MAX_CONTENT_GUTTER_CLASS =
  '[--spacing-page-inline:max(3rem,calc((100%_-_100rem)/2))]'

interface ResourceProps {
  children: ReactNode
  onContextMenu?: (e: React.MouseEvent) => void
}

/** Lets `Resource.Table` publish its row count to `Resource.Options` through the page's root. */
const SetResultCountContext = createContext<((count: number | null) => void) | null>(null)

/**
 * Compound page shell for resource pages (tables, files, knowledge, schedules,
 * logs, and the detail editors). Consumers import only `Resource` and fill the
 * defined slots as children:
 *
 * - `Resource.Header` — required, the top bar (title, or the trail and the record's own commands)
 * - `Resource.Options` — required, the control bar (search, filter, sort, then the page's actions)
 * - `Resource.Table` — optional; or `Resource.Body` for any custom body (list, chart, document)
 *
 * Invariant: the shell renders identically for every consumer. Consumers supply
 * content (columns, rows, cells) and behavior (handlers, configs) only — no
 * prop changes the shell's chrome, spacing, or structure. The only sanctioned
 * variation is replacing `Resource.Table` with a custom body.
 *
 * The shell owns the fixed column layout and is the positioning context for
 * absolutely-positioned overlays (action bars, slide-out sidebars); the
 * children own their own chrome.
 */
function ResourceRoot({ children, onContextMenu }: ResourceProps) {
  const [resultCount, setResultCount] = useState<number | null>(null)
  return (
    <div
      className={cn(
        'relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg)]',
        RESOURCE_MAX_CONTENT_GUTTER_CLASS
      )}
      onContextMenu={onContextMenu}
    >
      <SetResultCountContext value={setResultCount}>
        <ResourceResultCountContext value={resultCount}>{children}</ResourceResultCountContext>
      </SetResultCountContext>
    </div>
  )
}

/**
 * Imperative handle for `Resource.Table`. Lets a consumer drive virtualizer-aware
 * scrolling — required for keyboard navigation, since a `querySelector` on the
 * selected row's DOM node silently no-ops once that row is windowed out.
 */
export interface ResourceTableHandle {
  /** Scroll the row with the given id into view via the virtualizer (works even when the row is not in the DOM). */
  scrollToRow: (rowId: string) => void
  /** Scroll the row with the given id into view and move keyboard focus to it. */
  focusRow: (rowId: string) => void
}

/** Whether focus has nowhere to be: dropped to the page, as when its element left the DOM. */
function isFocusLost(): boolean {
  return !document.activeElement || document.activeElement === document.body
}

interface ResourceTableProps {
  columns: readonly ResourceColumn[]
  rows: ResourceRow[]
  selectedRowId?: string | null
  /** Optional imperative handle exposing {@link ResourceTableHandle} (e.g. for keyboard-nav scrolling). */
  apiRef?: RefObject<ResourceTableHandle | null>
  /**
   * Window the row list with `@tanstack/react-virtual`, keeping only the visible
   * slice in the DOM. Opt-in because it removes off-screen rows — a consumer that
   * reaches rows through the DOM rather than its own row ids must stay on the
   * full-DOM path. Row drag-and-drop works windowed: a drop target is only ever a
   * row under the pointer, and the drag's teardown never depends on its source row
   * staying mounted (`useDragTeardown`). Enable it only for unbounded, accumulating
   * lists (logs, files, tables, knowledge bases).
   */
  virtualized?: boolean
  selectable?: SelectableConfig
  rowDragDrop?: RowDragDropConfig
  onRowClick?: (rowId: string) => void
  onRowHover?: (rowId: string) => void
  onRowContextMenu?: (e: React.MouseEvent, rowId: string) => void
  onLoadMore?: () => void
  hasMore?: boolean
  /** The next page is loading: shows the spinner under the rows. */
  isLoadingMore?: boolean
  /**
   * Any request for the list is in flight, a background refetch included. Paging waits while it
   * runs and asks again once it settles, so a sentinel reached mid-refetch is not left idle.
   * Defaults to `isLoadingMore`.
   */
  isFetching?: boolean
  /**
   * The last next-page load failed. Paging then waits for the sentinel to leave view and come
   * back before asking again, rather than retrying a failing request in a loop.
   */
  loadMoreFailed?: boolean
  pagination?: PaginationConfig
  /**
   * Sanctioned overlay slot. Rendered absolutely against the table region
   * (action bars, slide-out sidebars, drop targets). The overlay owns its own
   * chrome and positioning; it never alters the table's rendering.
   */
  overlay?: ReactNode
  /**
   * Sanctioned empty slot: one muted line where the first row would be, under the first column's
   * header (past the checkbox lane when the list is selectable), rendered below
   * the column headers when `rows` is empty. It never replaces the table region or the
   * headers — the chrome guarantee holds. Pass the copy
   * ("No tables yet") or a `ResourceNoResults` from `@/components/resource-states`.
   */
  emptyState?: ReactNode
}

/**
 * Data table body, module-private and exposed only as `Resource.Table` — the
 * compound member is the sole way consumers render it.
 *
 * Chrome guarantee: the table region and column headers render unconditionally —
 * no prop or row state (empty, loading, error) ever drops them. Structural
 * additions (checkbox column, load-more sentinel, pagination bar) are driven
 * purely by which configs the consumer supplies and always render the canonical
 * chrome.
 *
 * The table is built from `<div>`s carrying explicit ARIA roles (`table`,
 * `rowgroup`, `row`, `columnheader`, `cell`) rather than native table elements:
 * the rows use CSS grid for column alignment, and `display: grid` on a native
 * `<table>` strips its implicit table semantics, so the roles are declared
 * directly. Column widths come from a shared grid track list (see
 * {@link buildGridTemplateColumns});
 * columns that no longer clear their floors drop by `dropOrder` rather than scroll sideways.
 * When `virtualized`, the body windows with `@tanstack/react-virtual` so only
 * the visible row slice is in the DOM, bounding DOM size and memory on lists
 * that accumulate many pages.
 */
const ResourceTable = memo(function ResourceTable({
  columns,
  rows,
  selectedRowId,
  apiRef,
  virtualized = false,
  selectable,
  rowDragDrop,
  onRowClick,
  onRowHover,
  onRowContextMenu,
  onLoadMore,
  hasMore,
  isLoadingMore,
  isFetching = isLoadingMore,
  loadMoreFailed = false,
  pagination,
  overlay,
  emptyState,
}: ResourceTableProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  /**
   * Re-armed whenever a load settles: an observer only reports a change in intersection, so a
   * sentinel still on screen after the rows it revealed (or a request it was refused during)
   * would otherwise never ask again.
   */
  const loadMoreRef = useLoadMoreSentinel({
    onLoadMore,
    enabled: Boolean(hasMore) && !isFetching,
    waitForReentry: loadMoreFailed,
  })

  const showEmptyState = rows.length === 0 && Boolean(emptyState)

  /**
   * Known only when every result is on screen: no more pages to load, not split across numbered
   * pages (whose total this table never sees), and an empty list showing its line rather than loading.
   */
  const resultCount =
    hasMore || (pagination && pagination.totalPages > 1) || (rows.length === 0 && !emptyState)
      ? null
      : rows.length
  const setResultCount = useContext(SetResultCountContext)
  useEffect(() => {
    setResultCount?.(resultCount)
    return () => setResultCount?.(null)
  }, [setResultCount, resultCount])

  const [contextMenuRowId, setContextMenuRowId] = useState<string | null>(null)

  const wrappedOnRowContextMenu = useCallback(
    (e: React.MouseEvent, rowId: string) => {
      setContextMenuRowId(rowId)
      onRowContextMenu?.(e, rowId)
    },
    [onRowContextMenu]
  )

  useEffect(() => {
    if (!contextMenuRowId) return
    const clear = () => setContextMenuRowId(null)
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        document.removeEventListener('keydown', handleKeyDown)
        clear()
      }
    }
    const timeoutId = setTimeout(() => {
      document.addEventListener('pointerdown', clear, { once: true })
      document.addEventListener('keydown', handleKeyDown)
    }, 0)
    return () => {
      clearTimeout(timeoutId)
      document.removeEventListener('pointerdown', clear)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [contextMenuRowId])

  const hasCheckbox = selectable != null
  const bodyDrop = rowDragDrop?.body

  const handleSelectAll = useCallback(
    (checked: boolean | 'indeterminate') => {
      selectable?.onSelectAll(checked === true)
    },
    [selectable]
  )

  const tableRef = useRef<HTMLDivElement>(null)
  const hasRowActions = onRowContextMenu != null
  const visibleColumns = useVisibleColumns(scrollRef, tableRef, columns, hasCheckbox, hasRowActions)
  const gridTemplateColumns = useMemo(
    () => buildGridTemplateColumns(visibleColumns, hasCheckbox, hasRowActions),
    [visibleColumns, hasCheckbox, hasRowActions]
  )

  /**
   * Windows the row list so only the visible slice (plus overscan) is in the
   * DOM, bounding DOM size and memory regardless of how many pages a consumer
   * accumulates. Rows are measured via {@link rowVirtualizer.measureElement} so
   * any single-line height variance stays pixel-exact.
   */
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT_ESTIMATE,
    overscan: ROW_OVERSCAN,
    getItemKey: (index) => rows[index].id,
  })

  const rowsRef = useRef(rows)
  rowsRef.current = rows

  /** Scrolls a row into the window; false when the row isn't in the list. */
  const scrollToRow = useCallback(
    (rowId: string) => {
      const index = rowsRef.current.findIndex((row) => row.id === rowId)
      if (index < 0) return false
      rowVirtualizer.scrollToIndex(index, { align: 'auto' })
      return true
    },
    [rowVirtualizer]
  )

  /** Focuses a row, first scrolling a windowed-out one into the DOM. */
  const focusRow = useCallback(
    (rowId: string) => {
      const findRow = () =>
        tableRef.current?.querySelector<HTMLElement>(
          `[data-resource-row][data-row-id="${CSS.escape(rowId)}"]`
        )
      const row = findRow()
      if (row) {
        row.focus()
        return
      }
      if (scrollToRow(rowId)) requestAnimationFrame(() => findRow()?.focus())
    },
    [scrollToRow]
  )

  useImperativeHandle(apiRef, () => ({ scrollToRow, focusRow }), [scrollToRow, focusRow])

  /** The row that last held focus, so focus can move on when that row is deleted. */
  const focusedRowRef = useRef<{ id: string; index: number } | null>(null)
  const handleTableFocus = useCallback((e: React.FocusEvent<HTMLDivElement>) => {
    const rowId = (e.target as Element).closest('[data-resource-row]')?.getAttribute('data-row-id')
    const index = rowId ? rowsRef.current.findIndex((row) => row.id === rowId) : -1
    focusedRowRef.current = rowId && index >= 0 ? { id: rowId, index } : null
  }, [])
  /**
   * Focus leaving the list for the page (or nowhere) forgets the row, so a later refetch that drops
   * it cannot pull focus back. A row removed while focused, or focus moving into a menu or dialog
   * opened from it, still counts as focused.
   */
  const handleTableBlur = useCallback((e: React.FocusEvent<HTMLDivElement>) => {
    const next = e.relatedTarget
    if (next instanceof Node && e.currentTarget.contains(next)) return
    const blurred = e.target
    queueMicrotask(() => {
      if (blurred.isConnected && !isOverlayOpen()) focusedRowRef.current = null
    })
  }, [])

  /**
   * When the focused row leaves the list (deleted, moved), focus would drop to the page and a
   * keyboard user would start over from the top. It moves to the row that took its place, the
   * new last row, or the list itself when no row is left. A confirm dialog still open over the
   * list is waited out: its close hands focus back to the row that is gone. A list that shares no
   * row with the last one (a folder opened, a page turned) is a new list, not a deletion.
   */
  const previousRowIdsRef = useRef<Set<string> | null>(null)
  useEffect(() => {
    const previousRowIds = previousRowIdsRef.current ?? new Set<string>()
    const rowIds = new Set(rows.map((row) => row.id))
    previousRowIdsRef.current = rowIds
    const lost = focusedRowRef.current
    if (!lost || rowIds.has(lost.id)) return
    if (rows.length > 0 && !rows.some((row) => previousRowIds.has(row.id))) {
      focusedRowRef.current = null
      return
    }
    let frame = 0
    const moveFocus = () => {
      if (isOverlayOpen()) {
        frame = requestAnimationFrame(moveFocus)
        return
      }
      focusedRowRef.current = null
      if (!isFocusLost()) return
      const next = rows[Math.min(lost.index, rows.length - 1)]
      if (next) focusRow(next.id)
      else scrollRef.current?.focus({ preventScroll: true })
    }
    moveFocus()
    return () => cancelAnimationFrame(frame)
  }, [rows, focusRow])

  const virtualRows = rowVirtualizer.getVirtualItems()
  const totalSize = rowVirtualizer.getTotalSize()

  return (
    <div className='relative flex min-h-0 flex-1 flex-col overflow-hidden'>
      <div
        ref={scrollRef}
        data-scroll-region=''
        tabIndex={-1}
        className='min-h-0 flex-1 overflow-y-auto overscroll-none outline-hidden'
        onFocus={handleTableFocus}
        onBlur={handleTableBlur}
        onDragOver={bodyDrop?.onDragOver}
        onDragLeave={bodyDrop?.onDragLeave}
        onDrop={bodyDrop?.onDrop}
      >
        <div
          ref={tableRef}
          role='table'
          className={cn(
            'grid w-full text-control',
            TABLE_INSET_CLASS,
            FIRST_COLUMN_FLOOR_CLASS,
            hasRowActions && ROW_ACTIONS_LANE_CLASS
          )}
        >
          <div role='rowgroup' className='sticky top-0 z-10 grid bg-[var(--bg)]'>
            <div role='row' className={GRID_ROW_CLASS} style={{ gridTemplateColumns }}>
              {hasCheckbox && (
                <div role='columnheader' className='flex h-8 items-center max-md:h-11'>
                  {/* An empty list has nothing to select, so it draws no select-all. */}
                  {rows.length > 0 && (
                    <Checkbox
                      size='sm'
                      checked={
                        selectable.isAllSelected
                          ? true
                          : selectable.selectedIds.size > 0
                            ? 'indeterminate'
                            : false
                      }
                      onCheckedChange={handleSelectAll}
                      disabled={selectable.disabled}
                      aria-label='Select all'
                      className='max-md:before:-inset-3.75'
                    />
                  )}
                </div>
              )}
              {visibleColumns.map((col, index) => (
                <div
                  key={col.id}
                  role='columnheader'
                  className={cn(
                    'flex h-8 min-w-0 items-center text-left text-caption font-normal text-[var(--text-muted)] max-md:h-11',
                    col.align === 'end' && 'justify-end text-right',
                    endColumnPadding(col, index, visibleColumns.length)
                  )}
                >
                  <span className='min-w-0 truncate'>{col.header}</span>
                </div>
              ))}
              {hasRowActions && <div role='columnheader' aria-label='Actions' />}
            </div>
          </div>
          <div
            role='rowgroup'
            className={cn('grid', virtualized && 'relative')}
            style={virtualized ? { height: totalSize } : undefined}
          >
            {virtualized
              ? virtualRows.map((virtualRow) => {
                  const row = rows[virtualRow.index]
                  return (
                    <DataRow
                      key={virtualRow.key}
                      ref={rowVirtualizer.measureElement}
                      dataIndex={virtualRow.index}
                      translateY={virtualRow.start}
                      gridTemplateColumns={gridTemplateColumns}
                      row={row}
                      columns={visibleColumns}
                      selectedRowId={selectedRowId}
                      selectable={selectable}
                      rowDragDrop={rowDragDrop}
                      onRowClick={onRowClick}
                      onRowHover={onRowHover}
                      onRowContextMenu={onRowContextMenu ? wrappedOnRowContextMenu : undefined}
                      isContextMenuTarget={contextMenuRowId === row.id}
                      hasCheckbox={hasCheckbox}
                    />
                  )
                })
              : rows.map((row) => (
                  <DataRow
                    key={row.id}
                    gridTemplateColumns={gridTemplateColumns}
                    row={row}
                    columns={visibleColumns}
                    selectedRowId={selectedRowId}
                    selectable={selectable}
                    rowDragDrop={rowDragDrop}
                    onRowClick={onRowClick}
                    onRowHover={onRowHover}
                    onRowContextMenu={onRowContextMenu ? wrappedOnRowContextMenu : undefined}
                    isContextMenuTarget={contextMenuRowId === row.id}
                    hasCheckbox={hasCheckbox}
                  />
                ))}
          </div>
        </div>
        {showEmptyState ? (
          <EmptyLine
            inset='page'
            // Under the first column's header, past the checkbox lane (16px track + 16px gap).
            className={cn(hasCheckbox && 'pl-12 md:pl-[calc(var(--spacing-page-inline)+2rem)]')}
          >
            {emptyState}
          </EmptyLine>
        ) : null}
        {hasMore && (
          <div ref={loadMoreRef} className='flex items-center justify-center py-3'>
            {isLoadingMore && <Spinner />}
          </div>
        )}
      </div>
      {bodyDrop?.isActive && (
        /**
         * A soft tint over the whole list region, not a line around it. This is the workflow
         * sidebar's own drop-inside affordance (`bg-[var(--text-muted)] opacity-10`), and it
         * is the right weight here: a hairline stretched around the entire pane reads as a
         * window border rather than a drop target, and being painted at the scrollport edge it
         * also got its corners shaved by the parent's `overflow-hidden`. A fill has no corners
         * to clip and no edge to fight the surrounding chrome.
         */
        <div
          aria-hidden
          className='pointer-events-none absolute inset-0 bg-[var(--text-muted)] opacity-10'
        />
      )}
      {overlay}
      {pagination && pagination.totalPages > 1 && (
        <Pagination
          currentPage={pagination.currentPage}
          totalPages={pagination.totalPages}
          onPageChange={pagination.onPageChange}
        />
      )}
    </div>
  )
})

const Pagination = memo(function Pagination({
  currentPage,
  totalPages,
  onPageChange,
}: {
  currentPage: number
  totalPages: number
  onPageChange: (page: number) => void
}) {
  return (
    <div className='flex items-center justify-center bg-[var(--bg)] px-4 py-2.5'>
      <div className='flex items-center gap-1'>
        <Button
          aria-label='Previous page'
          variant='quiet'
          size='icon'
          onClick={() => onPageChange(currentPage - 1)}
          disabled={currentPage <= 1}
          disabledReason='Already on first page'
        >
          <ChevronLeft className='size-4' />
        </Button>
        <div className='mx-3 flex items-center gap-1'>
          {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => {
            let page: number
            if (totalPages <= 5) {
              page = i + 1
            } else if (currentPage <= 3) {
              page = i + 1
            } else if (currentPage >= totalPages - 2) {
              page = totalPages - 4 + i
            } else {
              page = currentPage - 2 + i
            }
            if (page < 1 || page > totalPages) return null
            return (
              <Chip
                key={page}
                active={page === currentPage}
                aria-current={page === currentPage ? 'page' : undefined}
                className='tabular-nums'
                onClick={() => onPageChange(page)}
              >
                {page}
              </Chip>
            )
          })}
        </div>
        <Button
          aria-label='Next page'
          variant='quiet'
          size='icon'
          onClick={() => onPageChange(currentPage + 1)}
          disabled={currentPage >= totalPages}
          disabledReason='Already on last page'
        >
          <ChevronRight className='size-4' />
        </Button>
      </div>
    </div>
  )
})

interface CellContentProps {
  /** Pre-rendered icon node (a glyph or a person's `Avatar`); auto-sized to the chip icon size. */
  icon?: ReactNode
  label: string
  content?: ReactNode
  editing?: ResourceCellEditing
  pinned?: boolean
  highlight?: string
  /** Every column after the first reads in muted ink, so the row's name leads. */
  muted?: boolean
}

const CellContent = memo(function CellContent({
  icon,
  label,
  content,
  editing,
  pinned,
  highlight,
  muted = false,
}: CellContentProps) {
  if (editing) {
    return (
      <span className={cn('flex min-w-0 items-center', chipContentGap)}>
        {icon && <span className={cellIconNodeClass}>{icon}</span>}
        <InlineRenameInput
          value={editing.value}
          onChange={editing.onChange}
          onSubmit={editing.onSubmit}
          onCancel={editing.onCancel}
          saving={editing.saving}
        />
      </span>
    )
  }
  if (content) {
    if (!icon) return <>{content}</>
    return (
      <span className={cn('flex min-w-0 items-center', chipContentGap)}>
        <span className={cellIconNodeClass}>{icon}</span>
        {content}
      </span>
    )
  }
  // An empty cell stays blank, as in the design: no dash or placeholder.
  if (!label && !icon) return null
  return (
    <span className={cn('flex min-w-0 items-center', chipContentGap)}>
      {icon && <span className={cellIconNodeClass}>{icon}</span>}
      <FloatingOverflowText
        label={label}
        className={cn(
          'block',
          chipContentLabelClass,
          'text-control',
          muted && 'text-[var(--text-muted)]'
        )}
      >
        {highlight ? <SearchHighlight text={label} searchQuery={highlight} /> : undefined}
      </FloatingOverflowText>
      {pinned && (
        <Pin className='size-3.5 shrink-0 text-[var(--text-icon)]' role='img' aria-label='Pinned' />
      )}
    </span>
  )
})

interface DataRowProps {
  row: ResourceRow
  columns: readonly ResourceColumn[]
  selectedRowId?: string | null
  selectable?: SelectableConfig
  rowDragDrop?: RowDragDropConfig
  onRowClick?: (rowId: string) => void
  onRowHover?: (rowId: string) => void
  onRowContextMenu?: (e: React.MouseEvent, rowId: string) => void
  isContextMenuTarget?: boolean
  hasCheckbox: boolean
  /** CSS grid track list shared with the header so columns stay aligned. */
  gridTemplateColumns: string
  /**
   * Virtual row offset. When set, the row is absolutely positioned within the
   * sized tbody (windowed mode); when omitted, the row renders in normal grid
   * flow (full-DOM mode).
   */
  translateY?: number
  /** Virtual index, consumed by the virtualizer's `measureElement` ref (windowed mode only). */
  dataIndex?: number
  /** Forwarded from the virtualizer so each mounted row is measured exactly (windowed mode only). */
  ref?: (node: HTMLDivElement | null) => void
}

const DataRow = memo(function DataRow({
  row,
  columns,
  selectedRowId,
  selectable,
  rowDragDrop,
  onRowClick,
  onRowHover,
  onRowContextMenu,
  isContextMenuTarget,
  hasCheckbox,
  gridTemplateColumns,
  translateY,
  dataIndex,
  ref,
}: DataRowProps) {
  const isSelected = selectable?.selectedIds.has(row.id) ?? false
  const isDraggable = rowDragDrop?.isRowDraggable?.(row.id) ?? false
  const isDropTarget = rowDragDrop?.isRowDropTarget?.(row.id) ?? false
  const isActiveDropTarget = rowDragDrop?.activeDropTargetId === row.id
  const isDragging = rowDragDrop?.draggedRowIds?.has(row.id) ?? false
  const isAnyDragActive = rowDragDrop?.isAnyDragActive ?? false
  const hasActiveSelection = (selectable?.selectedIds.size ?? 0) > 0
  /** Hover and active are mutually exclusive, so a selected row holds its surface through hover. */
  const isRowActive = selectedRowId === row.id || isSelected || isContextMenuTarget
  const rowName = row.cells[columns[0]?.id]?.label
  const menuButtonRef = useRef<HTMLButtonElement>(null)

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (
        selectable &&
        !selectable.disabled &&
        (e.shiftKey || e.metaKey || e.ctrlKey || !onRowClick || hasActiveSelection)
      ) {
        e.preventDefault()
        selectable.onSelectRow(row.id, !isSelected, e.shiftKey)
        return
      }
      onRowClick?.(row.id)
    },
    [hasActiveSelection, isSelected, onRowClick, row.id, selectable]
  )

  /** Enter on the focused row does what a plain click does; a focused control inside keeps its own keys. */
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return
    if (onRowContextMenu && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
      // macOS has no key that fires `contextmenu`, so the row's ⋯ raises one; the menu then opens
      // under the ⋯ through the same handler a right-click uses.
      e.preventDefault()
      raiseContextMenu(menuButtonRef.current ?? e.currentTarget)
      return
    }
    if (e.key !== 'Enter') return
    e.preventDefault()
    if (selectable && !selectable.disabled && hasActiveSelection) {
      selectable.onSelectRow(row.id, !isSelected, false)
      return
    }
    onRowClick?.(row.id)
  }

  const handleMouseEnter = useCallback(() => {
    onRowHover?.(row.id)
  }, [onRowHover, row.id])

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      onRowContextMenu?.(e, row.id)
    },
    [onRowContextMenu, row.id]
  )

  const shiftKeyRef = useRef(false)

  const handleSelectRowClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    shiftKeyRef.current = e.shiftKey
  }, [])

  const handleSelectRow = useCallback(
    (checked: boolean | 'indeterminate') => {
      selectable?.onSelectRow(row.id, checked === true, shiftKeyRef.current)
      shiftKeyRef.current = false
    },
    [selectable, row.id]
  )

  const handleDragStart = (e: DragEvent<HTMLDivElement>) => {
    rowDragDrop?.onDragStart?.(e, row.id)
  }

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    rowDragDrop?.onDragOver?.(e, row.id)
  }

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    rowDragDrop?.onDragLeave?.(e, row.id)
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    rowDragDrop?.onDrop?.(e, row.id)
  }

  const handleDragEnd = (e: DragEvent<HTMLDivElement>) => {
    rowDragDrop?.onDragEnd?.(e, row.id)
  }

  const isWindowed = translateY !== undefined
  const rowStyle: CSSProperties = isWindowed
    ? { gridTemplateColumns, transform: `translateY(${translateY}px)` }
    : { gridTemplateColumns }

  return (
    <div
      ref={ref}
      role='row'
      data-index={dataIndex}
      data-resource-row
      data-row-id={row.id}
      className={cn(
        GRID_ROW_CLASS,
        'w-full rounded-md transition-colors',
        onRowClick && focusRingClass,
        isWindowed && 'absolute top-0 left-0',
        !isAnyDragActive && !isRowActive && chipHoverSurfaceClass,
        onRowClick && 'cursor-pointer',
        isDraggable && 'cursor-grab active:cursor-grabbing',
        isRowActive && chipActiveSurfaceClass,
        /** See {@link chipDropTargetSurfaceClass} for why this is neutral and drawn inset. */
        isActiveDropTarget && chipDropTargetSurfaceClass,
        (isDragging || (isAnyDragActive && isSelected && !isActiveDropTarget)) && 'opacity-50'
      )}
      style={rowStyle}
      draggable={isDraggable}
      tabIndex={onRowClick ? 0 : undefined}
      aria-keyshortcuts={onRowClick && onRowContextMenu ? 'Shift+F10' : undefined}
      onClick={onRowClick || selectable ? handleClick : undefined}
      onKeyDown={onRowClick ? handleKeyDown : undefined}
      onMouseEnter={handleMouseEnter}
      onContextMenu={onRowContextMenu ? handleContextMenu : undefined}
      onDragStart={isDraggable ? handleDragStart : undefined}
      onDragOver={isDropTarget ? handleDragOver : undefined}
      onDragLeave={isDropTarget ? handleDragLeave : undefined}
      onDrop={isDropTarget ? handleDrop : undefined}
      onDragEnd={isDraggable ? handleDragEnd : undefined}
    >
      {hasCheckbox && selectable && (
        <div role='cell' className='flex items-center'>
          <Checkbox
            size='sm'
            checked={isSelected}
            onCheckedChange={handleSelectRow}
            disabled={selectable.disabled}
            aria-label={`Select ${rowName || 'row'}`}
            className='max-md:before:-inset-3.75'
            onClick={handleSelectRowClick}
          />
        </div>
      )}
      {columns.map((col, index) => {
        const cell = row.cells[col.id]
        return (
          <div
            key={col.id}
            role='cell'
            className={cn(
              'flex min-h-11 min-w-0 items-center gap-1 md:min-h-10 md:py-2.5 pointer-coarse:py-0',
              col.align === 'end' && 'justify-end tabular-nums',
              endColumnPadding(col, index, columns.length)
            )}
          >
            <CellContent
              muted={index > 0}
              icon={cell?.icon}
              label={cell?.label ?? ''}
              content={cell?.content}
              editing={cell?.editing}
              pinned={cell?.pinned}
              highlight={cell?.highlight}
            />
          </div>
        )
      })}
      {onRowContextMenu && (
        <div role='cell' className='flex items-center justify-end'>
          <Chip
            ref={menuButtonRef}
            leftIcon={MoreHorizontal}
            iconOnly
            size='md'
            edge='end'
            aria-haspopup='menu'
            aria-label={rowName ? `Actions for ${rowName}` : 'Row actions'}
            className='max-md:size-11 pointer-coarse:size-11'
            onClick={(event) => {
              event.stopPropagation()
              // Raised as the row's own contextmenu, so a press, a key and a right-click all open
              // the one menu through the same handler.
              raiseContextMenu(event.currentTarget)
            }}
          />
        </div>
      )}
    </div>
  )
})

/**
 * Raises a pointer-less `contextmenu` from `element`, which `getContextMenuPosition` anchors to the
 * element: under a ⋯ (`aria-haspopup='menu'`) the menu lines up with the ⋯'s right edge.
 */
function raiseContextMenu(element: HTMLElement) {
  element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
}

const RESOURCE_SCROLL_BODY_CLASS =
  'min-h-0 flex-1 overflow-y-auto px-4 pb-[env(safe-area-inset-bottom)] md:[scrollbar-gutter:stable] md:px-page-inline'

const RESOURCE_BODY_WIDTH_CLASS = {
  full: '',
  page: 'mx-auto max-w-page',
} as const

interface ResourceBodyProps {
  children: ReactNode
  /** Lays the body out as a column with this gap, e.g. `gap-8` between a list and its notice. */
  className?: string
  /**
   * `full` spans the page gutter; `page` centres a detail page's column at `max-w-page`.
   */
  width?: keyof typeof RESOURCE_BODY_WIDTH_CLASS
  /** The scrolling element, for a page that restores or measures its scroll. */
  ref?: Ref<HTMLDivElement>
  /** Extra classes on the scrolling element, such as a container-query name. */
  scrollClassName?: string
  /** Fades the scrolling element's top and bottom edges while they hide content. */
  scrollEdges?: { top: boolean; bottom: boolean }
}

/**
 * The scrolling body of a resource page that has no table (a list, a chart, a document). It
 * holds content on the page gutter, the same edge as the title and the search field, and keeps
 * the bottom page padding, so a custom body lines up with every table page.
 */
function ResourceBody({
  children,
  className,
  width = 'full',
  ref,
  scrollClassName,
  scrollEdges,
}: ResourceBodyProps) {
  return (
    <div
      ref={ref}
      data-scroll-region=''
      className={cn(RESOURCE_SCROLL_BODY_CLASS, scrollEdges && scrollFadeClass, scrollClassName)}
      {...(scrollEdges ? scrollFadeAttributes(scrollEdges) : undefined)}
    >
      <div
        className={cn(
          'flex w-full flex-col pb-page-block',
          RESOURCE_BODY_WIDTH_CLASS[width],
          className
        )}
      >
        {children}
      </div>
    </div>
  )
}

/**
 * The single public entry point. `Resource` is the layout shell; its compound
 * members are the only building blocks consumers compose. Import `Resource` and
 * nothing else from this module.
 */
export const Resource = Object.assign(ResourceRoot, {
  Header: ResourceHeader,
  Options: ResourceOptions,
  Table: ResourceTable,
  Body: ResourceBody,
})
