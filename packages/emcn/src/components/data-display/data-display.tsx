'use client'

import {
  type CSSProperties,
  type DragEvent,
  Fragment,
  type MouseEvent,
  memo,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { defaultRangeExtractor, type Range, useVirtualizer } from '@tanstack/react-virtual'
import Link from 'next/link'
import { Button } from '#emcn/components/button/button'
import { Checkbox } from '#emcn/components/checkbox/checkbox'
import styles from '#emcn/components/data-display/data-display.module.css'
import { Icon, type IconName } from '#emcn/components/icon/icon'
import { ContextMenu, Menu, type MenuAction } from '#emcn/components/menu/menu'
import { OverflowText } from '#emcn/components/overflow-text/overflow-text'
import { LoadMoreFooter } from '#emcn/components/scroll-area/load-more-footer'
import { ScrollArea } from '#emcn/components/scroll-area/scroll-area'
import type { LoadMoreState } from '#emcn/components/scroll-area/use-load-more'
import { useScrollEdges } from '#emcn/components/scroll-area/use-scroll-edges'
import { Tabs } from '#emcn/components/tabs/tabs'
import { Tooltip } from '#emcn/components/tooltip/tooltip'
import { registry } from '#emcn/styles/registry'

interface MetricGroupProps {
  metrics: readonly { label: string; value: string | number; description?: string }[]
}

export function MetricGroup({ metrics }: MetricGroupProps) {
  return (
    <div className={styles.metricFrame}>
      <dl className={styles.metrics} data-count={metrics.length <= 4 ? metrics.length : undefined}>
        {metrics.map(({ label, value, description }) => (
          <div className={styles.metric} key={label}>
            <dt className={styles.metricLabel} data-type='T052'>
              {label}
              {description && (
                <Tooltip label={description}>
                  <Button iconLeft='I047' label={`About ${label.toLowerCase()}`} size='sm' />
                </Tooltip>
              )}
            </dt>
            <dd data-type='T076'>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

interface TableLabelProps {
  leading?: ReactNode
  children: ReactNode
  /** Keep a related hidden column readable below the compact table breakpoint. */
  compactDetail?: ReactNode
}

/** A table cell's name with its avatar, favicon or provider mark. */
export function TableLabel({ leading, children, compactDetail }: TableLabelProps) {
  const label =
    typeof children === 'string' ? (
      <OverflowText text={children}>{children}</OverflowText>
    ) : (
      children
    )
  return (
    <span className={styles.label}>
      {leading}
      {compactDetail ? (
        <span className={styles.labelBody}>
          <span>{label}</span>
          <span className={styles.compactDetail}>{compactDetail}</span>
        </span>
      ) : (
        label
      )}
    </span>
  )
}

type TableColumn = {
  key: string
  label: string
  showFrom?: 'compact' | 'wide'
  /** The column's share of a table wide enough for every column; narrower tables split evenly. */
  share?: `${number}%`
  /** The column a row is read by, wider than the columns that share the rest. */
  primary?: boolean
  /** Prefer a readable width while sharing narrower space with the other columns. */
  width?: 'compact' | 'regular'
  /** Offer this column to `onSortChange`. The caller owns the order of `rows`. */
  sortable?: boolean
} & (
  | { kind: 'text' | 'status' | 'number' | 'percent' }
  | { kind: 'duration'; unit: 'millisecond' | 'second' | 'minute' | 'hour' | 'day' }
  | { kind: 'currency'; currency: string }
)

type RowDragHandler = (event: DragEvent<HTMLElement>) => void

/** Moving a row by drag and drop; the caller owns what a drag carries and where it lands. */
interface TableRowDrag {
  draggable?: boolean
  onDragStart?: RowDragHandler
  onDragEnd?: RowDragHandler
  onDragOver?: RowDragHandler
  onDragLeave?: RowDragHandler
  onDrop?: RowDragHandler
  /** The row a release would drop onto, painted as the selected row is. */
  target?: boolean
  /** The row is being dragged, so its values read as muted. */
  dragged?: boolean
}

/** A row's commands: its "…" and a secondary click anywhere on the row open the same menu. */
interface TableRowMenu {
  label: string
  /** A function is called only once the menu opens, so a closed row builds none of its actions. */
  actions: readonly MenuAction[] | (() => readonly MenuAction[])
  onOpenChange?: (open: boolean) => void
}

interface TableRow {
  id: string
  values: Readonly<Partial<Record<string, string | number | null>>>
  /** Custom cell content. Whole-row targets keep independent controls in `action`. */
  cells?: Readonly<Partial<Record<string, ReactNode>>>
  selectionDisabled?: boolean
  /** Explain why this row cannot join a bulk selection. */
  selectionDisabledReason?: string
  /** Make the whole row open this destination, through a link on its first cell. */
  href?: string
  /** Hold the link's prefetch, for a long list of the same route. */
  prefetch?: boolean
  /** Make the whole row run this, through a button on its first cell. */
  onOpen?: () => void
  /** A control beside the row's target, in a trailing column. */
  action?: ReactNode
  /** Glyphs after the row's first value, such as pinned or locked, each named for assistive technology. */
  badges?: readonly { icon: IconName; label: string }[]
  menu?: TableRowMenu
  drag?: TableRowDrag
}

interface TableSort {
  column: string
  direction: 'asc' | 'desc'
}

interface TableSelection {
  /** Select-all changes only supplied, enabled rows and preserves selection outside this view. */
  selectedIds: readonly string[]
  onChange: (ids: string[]) => void
  rowLabel: (row: TableRow) => string
  /** Controls revealed for a nonempty selection; the caller owns their availability and behavior. */
  actions?: ReactNode
  /** At most one row: no select-all, and checking a row replaces the selection. */
  single?: boolean
}

interface TableWindow {
  /** A row kept mounted wherever it sits, so a returning list can scroll it into view. */
  keepRowId?: string | null
  /** Told the index of the last row in view as the reader scrolls. */
  onRowsInView?: (lastIndex: number) => void
}

interface TableTabs {
  label: string
  items: readonly { id: string; label: string }[]
  current: string
  onSelect: (id: string) => void
}

interface DataTableProps {
  title: string
  /** Name the table for assistive technology only, where the page already titles it. */
  titleHidden?: boolean
  control?: ReactNode
  tabs?: TableTabs
  /** The toolbar's search, one width on every page, as a control bar's is. */
  search?: ReactNode
  /** Persistent trailing controls, after any selection actions. */
  toolbarEnd?: ReactNode
  selection?: TableSelection
  locale?: string
  columns: readonly TableColumn[]
  rows: readonly TableRow[]
  sort?: TableSort
  onSortChange?: (sort: TableSort) => void
  loadMore?: LoadMoreState
  /** Window a long list in the page's own scroller, keeping the column headers in view. */
  virtualized?: boolean | TableWindow
  /**
   * Fill the height it is given, for a page that never scrolls: the toolbar and the column headers
   * hold their place and only the rows scroll beneath them.
   */
  bounded?: boolean
  /** Mark rows that open a destination with a trailing chevron, at every width. */
  rowChevron?: boolean
  /** Keep the trailing action column present when filtering removes every row. */
  rowActions?: boolean
  /**
   * The one line a table with no rows shows where its first row would be (L469), such as "No people
   * with access yet". It is also the table's state while its rows load.
   */
  empty?: string
}

function columnFormat(column: TableColumn, locale: string) {
  switch (column.kind) {
    case 'percent':
      return new Intl.NumberFormat(locale, {
        style: 'percent',
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })
    case 'currency':
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: column.currency,
        minimumFractionDigits: 0,
      })
    case 'duration':
      return new Intl.NumberFormat(locale, { style: 'unit', unit: column.unit })
    case 'number':
      return new Intl.NumberFormat(locale)
    default:
      return null
  }
}

function cellText(value: string | number | null | undefined, format: Intl.NumberFormat | null) {
  if (format)
    return typeof value === 'number' && Number.isFinite(value) ? format.format(value) : '—'
  return value === '' || value == null ? '—' : value
}

type TableField = TableColumn & { format: Intl.NumberFormat | null }

interface TableRowViewProps {
  row: TableRow
  fields: readonly TableField[]
  actionColumn: boolean
  rowChevron?: boolean
  index?: number
  rowRef?: Ref<HTMLTableRowElement>
  selection?: TableSelection
  selected?: boolean
  onRowMenu?: (row: TableRow, event: MouseEvent<HTMLTableRowElement>) => void
}

const TableRowView = memo(function TableRowView({
  row,
  fields,
  actionColumn,
  rowChevron,
  index,
  rowRef,
  selection,
  selected,
  onRowMenu,
}: TableRowViewProps) {
  const { drag, menu } = row
  return (
    <tr
      ref={rowRef}
      data-index={index}
      aria-rowindex={index === undefined ? undefined : index + 2}
      data-openable={row.href || row.onOpen ? true : undefined}
      data-selected={selected || drag?.target || undefined}
      data-dragged={drag?.dragged || undefined}
      draggable={drag?.draggable}
      onDragStart={drag?.onDragStart}
      onDragEnd={drag?.onDragEnd}
      onDragOver={drag?.onDragOver}
      onDragLeave={drag?.onDragLeave}
      onDrop={drag?.onDrop}
      onContextMenu={menu && onRowMenu ? (event) => onRowMenu(row, event) : undefined}
    >
      {selection && (
        <td data-kind='selection'>
          <Checkbox
            label={`Select ${selection.rowLabel(row)}`}
            labelHidden
            checked={selected}
            disabled={row.selectionDisabled}
            disabledReason={row.selectionDisabledReason}
            onCheckedChange={(checked) =>
              selection.onChange(
                selection.single
                  ? checked
                    ? [row.id]
                    : []
                  : checked
                    ? [...new Set([...selection.selectedIds, row.id])]
                    : selection.selectedIds.filter((id) => id !== row.id)
              )
            }
          />
        </td>
      )}
      {fields.map((column, position) => {
        const custom = row.cells?.[column.key]
        const text = custom === undefined ? cellText(row.values[column.key], column.format) : null
        const empty = text === '—'
        // A cell keeps to one line: a long value fades at its end and shows whole on hover (L491).
        const content =
          text === null ? custom : <OverflowText text={String(text)}>{text}</OverflowText>
        const target =
          position === 0 && row.href ? (
            <Link href={row.href} prefetch={row.prefetch} className={styles.rowTarget}>
              {content}
            </Link>
          ) : position === 0 && row.onOpen ? (
            <button type='button' className={styles.rowTarget} onClick={row.onOpen}>
              {content}
            </button>
          ) : (
            content
          )
        return (
          <td
            key={column.key}
            data-kind={column.kind}
            data-label={column.label}
            data-from={column.showFrom}
            data-primary={column.primary || undefined}
            data-column-width={column.width}
            data-numeric={Boolean(column.format)}
            data-empty={empty || undefined}
          >
            {position === 0 && row.badges?.length ? (
              <span className={styles.badged}>
                {target}
                {row.badges.map((badge) => (
                  <Icon key={badge.icon} name={badge.icon} label={badge.label} />
                ))}
              </span>
            ) : (
              target
            )}
          </td>
        )
      })}
      {actionColumn && (
        <td data-kind='action' data-passive={row.action || menu ? undefined : true}>
          {row.action ??
            (menu ? (
              <Menu
                label={menu.label}
                icon='I108'
                align='end'
                actions={menu.actions}
                onOpenChange={menu.onOpenChange}
              />
            ) : (
              rowChevron && <Icon name='I032' />
            ))}
        </td>
      )}
    </tr>
  )
})

interface TableHeadProps {
  fields: readonly TableField[]
  actionColumn: boolean
  sort?: TableSort
  onSortChange?: (sort: TableSort) => void
  /** Select-all, or `false` for a selection column without one, as a single selection has. */
  selectionControl?: ReactNode
}

const ARIA_SORT = { asc: 'ascending', desc: 'descending', none: 'none' } as const

function TableHead({ fields, actionColumn, sort, onSortChange, selectionControl }: TableHeadProps) {
  return (
    <thead>
      <tr>
        {selectionControl !== undefined && (
          <th
            scope='col'
            data-kind='selection'
            aria-label={selectionControl ? undefined : 'Select'}
          >
            {selectionControl}
          </th>
        )}
        {fields.map((column) => {
          const sortable = column.sortable && onSortChange
          const direction = sort?.column === column.key ? sort.direction : undefined
          // A text header too narrow for its label fades it, as a cell does (L491); a number
          // column's fixed width fits its label, which keeps to the column's end.
          const label = column.format ? (
            column.label
          ) : (
            <OverflowText text={column.label}>{column.label}</OverflowText>
          )
          return (
            <th
              key={column.key}
              scope='col'
              style={
                column.share ? ({ '--column-width': column.share } as CSSProperties) : undefined
              }
              data-width={column.share ? true : undefined}
              aria-sort={sortable ? ARIA_SORT[direction ?? 'none'] : undefined}
              data-kind={column.kind}
              data-from={column.showFrom}
              data-primary={column.primary || undefined}
              data-column-width={column.width}
              data-numeric={Boolean(column.format)}
            >
              {sortable ? (
                <button
                  type='button'
                  className={styles.sort}
                  onClick={() =>
                    onSortChange({
                      column: column.key,
                      direction: direction === 'asc' ? 'desc' : 'asc',
                    })
                  }
                >
                  {label}
                  {direction && <Icon name={direction === 'asc' ? 'I023' : 'I102'} />}
                </button>
              ) : (
                label
              )}
            </th>
          )
        })}
        {actionColumn && <th scope='col' data-kind='action' aria-label='Actions' />}
      </tr>
    </thead>
  )
}

/** A row's resting height before it is measured: a control-height row. */
const ROW_HEIGHT_ESTIMATE = registry.sizeControl
/** The rows' `--gap-item`, which the table's border spacing draws between every row. */
const ROW_GAP = registry.gapItem
const ROW_OVERSCAN = 8
/** First-paint window, so a server render holds rows rather than an empty table. */
const INITIAL_VIEWPORT = { width: 0, height: 960 }

interface VirtualTableProps extends TableHeadProps {
  title: string
  rows: readonly TableRow[]
  rowChevron?: boolean
  selection?: TableSelection
  selectedIds: ReadonlySet<string>
  onRowMenu: (row: TableRow, event: MouseEvent<HTMLTableRowElement>) => void
  pinnedRowId?: string | null
  onRowsInView?: (lastIndex: number) => void
}

/**
 * Windows the rows in the page's own vertical scroller, so a long list scrolls with the page: only
 * rows near the viewport mount, spacer rows keep the table's full height, and the column headers
 * stay in view as the rows scroll beneath them.
 */
function VirtualTable({
  title,
  rows,
  fields,
  actionColumn,
  sort,
  onSortChange,
  rowChevron,
  selection,
  selectionControl,
  selectedIds,
  onRowMenu,
  pinnedRowId,
  onRowsInView,
}: VirtualTableProps) {
  const table = useRef<HTMLTableElement>(null)
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const [margin, setMargin] = useState(0)
  useLayoutEffect(() => {
    const element = table.current
    if (!element) return
    const viewport = element.closest<HTMLElement>('[data-scroll-axis="vertical"]')
    setScroller(viewport)
    if (!viewport) return
    const measure = () => {
      const body = element.tBodies[0] ?? element
      const offset =
        body.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop
      setMargin((current) => (Math.abs(current - offset) < 1 ? current : offset))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    const page = element.closest('main')
    if (page) observer.observe(page)
    return () => observer.disconnect()
  }, [])
  const getItemKey = useCallback((index: number) => rows[index]?.id ?? index, [rows])
  const pinnedIndex = pinnedRowId ? rows.findIndex((row) => row.id === pinnedRowId) : -1
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range)
      if (pinnedIndex < 0 || indexes.includes(pinnedIndex)) return indexes
      return [...indexes, pinnedIndex].sort((left, right) => left - right)
    },
    [pinnedIndex]
  )
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller,
    estimateSize: () => ROW_HEIGHT_ESTIMATE,
    overscan: ROW_OVERSCAN,
    gap: ROW_GAP,
    scrollMargin: margin,
    getItemKey,
    rangeExtractor,
    initialRect: INITIAL_VIEWPORT,
    // Measuring a row as it mounts must not flush a render into a table still mounting.
    useFlushSync: false,
  })
  const lastInView = virtualizer.range?.endIndex ?? 0
  useEffect(() => {
    onRowsInView?.(lastInView)
  }, [onRowsInView, lastInView])
  // Where the content before the next row ends; a spacer row sits between two row gaps.
  let end = margin - ROW_GAP
  const entries = virtualizer.getVirtualItems().flatMap((item) => {
    const row = rows[item.index]
    if (!row) return []
    const spaceBefore = Math.max(0, item.start - end - 2 * ROW_GAP)
    end = item.end
    return [{ item, row, spaceBefore }]
  })
  const spaceAfter = Math.max(0, virtualizer.getTotalSize() + margin - end - ROW_GAP)
  return (
    <table
      ref={table}
      className={styles.table}
      aria-label={title}
      aria-rowcount={rows.length + 1}
      data-columns={fields.length}
      data-sized-columns={fields.some((field) => field.share) || undefined}
      data-sticky-head
    >
      <TableHead
        fields={fields}
        actionColumn={actionColumn}
        sort={sort}
        onSortChange={onSortChange}
        selectionControl={selectionControl}
      />
      <tbody>
        {entries.map(({ item, row, spaceBefore }) => (
          <Fragment key={item.key}>
            <VirtualSpacer
              blockSize={spaceBefore}
              fields={fields}
              actionColumn={actionColumn}
              selection={Boolean(selection)}
            />
            <TableRowView
              row={row}
              fields={fields}
              actionColumn={actionColumn}
              rowChevron={rowChevron}
              index={item.index}
              rowRef={virtualizer.measureElement}
              selection={selection}
              selected={selectedIds.has(row.id)}
              onRowMenu={onRowMenu}
            />
          </Fragment>
        ))}
        <VirtualSpacer
          blockSize={spaceAfter}
          fields={fields}
          actionColumn={actionColumn}
          selection={Boolean(selection)}
        />
      </tbody>
    </table>
  )
}

interface VirtualSpacerProps {
  blockSize: number
  fields: readonly TableField[]
  actionColumn: boolean
  selection: boolean
}

/**
 * Stands in for rows outside the window, keeping the native table's scroll height. One cell per
 * column, hidden with its column: a spanning cell would make a fixed table lay out every hidden
 * column as an empty one, squeezing the visible ones.
 */
function VirtualSpacer({ blockSize, fields, actionColumn, selection }: VirtualSpacerProps) {
  if (blockSize <= 0) return null
  return (
    <tr
      className={styles.spacer}
      ref={(row) => {
        row?.style.setProperty('block-size', `${blockSize}px`)
      }}
    >
      {selection && <td />}
      {fields.map((column) => (
        <td key={column.key} data-from={column.showFrom} />
      ))}
      {actionColumn && <td />}
    </tr>
  )
}

export function DataTable({
  title,
  titleHidden,
  control,
  tabs,
  search,
  toolbarEnd,
  selection,
  locale = 'en-US',
  columns,
  rows,
  sort,
  onSortChange,
  loadMore,
  virtualized,
  bounded,
  rowChevron,
  rowActions,
  empty = 'No rows',
}: DataTableProps) {
  const rowsScroller = useScrollEdges<HTMLDivElement>('vertical', { tabStop: true })
  const fields = columns.map((column) => ({ ...column, format: columnFormat(column, locale) }))
  const actionColumn =
    Boolean(rowActions || rowChevron) || rows.some((row) => row.action || row.menu)
  const selectedIds = new Set(selection?.selectedIds)
  const selectable = rows.filter((row) => !row.selectionDisabled)
  const selectedCount = selectable.filter((row) => selectedIds.has(row.id)).length
  const [menuAt, setMenuAt] = useState<{ x: number; y: number; menu: TableRowMenu } | null>(null)
  const onRowMenu = useCallback((row: TableRow, event: MouseEvent<HTMLTableRowElement>) => {
    const { menu } = row
    if (!menu) return
    event.preventDefault()
    event.stopPropagation()
    menu.onOpenChange?.(true)
    setMenuAt({ x: event.clientX, y: event.clientY, menu })
  }, [])
  const selectionControl = selection?.single ? (
    false
  ) : selection ? (
    <Checkbox
      label={`Select all ${title.toLowerCase()}`}
      labelHidden
      checked={selectable.length > 0 && selectedCount === selectable.length}
      indeterminate={selectedCount > 0 && selectedCount < selectable.length}
      disabled={!selectable.length}
      disabledReason={rows.length ? 'No selectable rows in this view' : undefined}
      onCheckedChange={(checked) => {
        const next = new Set(selectedIds)
        for (const row of selectable) {
          if (checked) next.add(row.id)
          else next.delete(row.id)
        }
        selection.onChange([...next])
      }}
    />
  ) : undefined
  const staticTable = (
    <table
      className={styles.table}
      aria-label={title}
      data-columns={fields.length}
      data-sized-columns={fields.some((field) => field.share) || undefined}
      data-sticky-head={bounded || undefined}
    >
      <TableHead
        fields={fields}
        actionColumn={actionColumn}
        sort={sort}
        onSortChange={onSortChange}
        selectionControl={selectionControl}
      />
      <tbody>
        {!rows.length && (
          <tr>
            {selection && <td data-kind='selection' />}
            <td
              data-kind='empty'
              colSpan={Math.max(
                1,
                fields.filter((column) => !column.showFrom).length + (actionColumn ? 1 : 0)
              )}
            >
              {empty}
            </td>
            {/* A column the width hides takes its own cell, so the empty row adds no column. */}
            {fields
              .filter((column) => column.showFrom)
              .map((column) => (
                <td key={column.key} data-from={column.showFrom} />
              ))}
          </tr>
        )}
        {rows.map((row) => (
          <TableRowView
            key={row.id}
            row={row}
            fields={fields}
            actionColumn={actionColumn}
            rowChevron={rowChevron}
            selection={selection}
            selected={selectedIds.has(row.id)}
            onRowMenu={onRowMenu}
          />
        ))}
      </tbody>
    </table>
  )
  const content = (
    <div className={styles.body} data-bounded={bounded || undefined}>
      {(search || toolbarEnd || selection) && (
        <div className={styles.toolbar}>
          {search && (
            <div className={styles.toolbarControls}>
              <div className={styles.toolbarSearch}>{search}</div>
            </div>
          )}
          {(selection || toolbarEnd) && (
            <div className={styles.toolbarEnd}>
              {selection && (
                <div
                  className={styles.selectionActions}
                  role='group'
                  aria-label='Selection actions'
                  data-empty={selectedIds.size === 0 || undefined}
                  aria-hidden={selectedIds.size === 0 || undefined}
                  inert={selectedIds.size === 0}
                >
                  {!selection.single && (
                    <span className={styles.selectionCount}>
                      <span className={styles.countWidth} aria-hidden>
                        {Math.max(rows.length, selectedIds.size).toLocaleString(locale)} selected
                      </span>
                      <span role='status'>{selectedIds.size.toLocaleString(locale)} selected</span>
                    </span>
                  )}
                  {selection.actions}
                </div>
              )}
              {toolbarEnd}
            </div>
          )}
        </div>
      )}
      <div
        ref={bounded ? rowsScroller : undefined}
        className={styles.tableViewport}
        data-bounded={bounded || undefined}
        // Set as it renders: a windowed table finds its scroller before this element's ref attaches.
        data-scroll-axis={bounded ? 'vertical' : undefined}
        data-sticky-head={bounded || undefined}
        role={bounded ? 'region' : undefined}
        aria-label={bounded ? title : undefined}
      >
        {virtualized && rows.length > 0 ? (
          <>
            <VirtualTable
              title={title}
              rows={rows}
              fields={fields}
              actionColumn={actionColumn}
              sort={sort}
              onSortChange={onSortChange}
              rowChevron={rowChevron}
              selection={selection}
              selectionControl={selectionControl}
              selectedIds={selectedIds}
              onRowMenu={onRowMenu}
              pinnedRowId={typeof virtualized === 'object' ? virtualized.keepRowId : undefined}
              onRowsInView={typeof virtualized === 'object' ? virtualized.onRowsInView : undefined}
            />
            {loadMore && <LoadMoreFooter state={loadMore} />}
          </>
        ) : (
          <>
            {bounded ? (
              staticTable
            ) : (
              <ScrollArea label={title} axis='horizontal'>
                {staticTable}
              </ScrollArea>
            )}
            {loadMore && <LoadMoreFooter state={loadMore} />}
          </>
        )}
      </div>
      {menuAt && (
        <ContextMenu
          label={menuAt.menu.label}
          actions={menuAt.menu.actions}
          point={menuAt}
          onClose={() => {
            menuAt.menu.onOpenChange?.(false)
            setMenuAt(null)
          }}
        />
      )}
    </div>
  )
  return (
    <section className={styles.section} data-bounded={bounded || undefined}>
      {(!titleHidden || control) && (
        <header className={styles.header}>
          {!titleHidden && <h2>{title}</h2>}
          {control}
        </header>
      )}
      {tabs ? (
        <Tabs
          label={tabs.label}
          current={tabs.current}
          onSelect={tabs.onSelect}
          items={tabs.items.map((item) => ({
            ...item,
            content: item.id === tabs.current ? content : null,
          }))}
        />
      ) : (
        content
      )}
    </section>
  )
}
