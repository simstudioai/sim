'use client'

import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { DataTable, TableLabel } from '@sim/emcn/data-display'
import { Input } from '@sim/emcn/field/inputs'
import { Icon } from '@sim/emcn/icon'
import { ContextMenu, Menu, type MenuAction } from '@sim/emcn/menu'
import { OverflowText } from '@sim/emcn/overflow-text'
import { escapeRegExp } from '@sim/utils/string'
import { ListEnd } from '@/app/(product)/_components/workspace/list-end/list-end'
import styles from '@/app/(product)/_components/workspace/resource-table/resource-table.module.css'
import type { ResourceDrag } from '@/app/(product)/_components/workspace/resource-table/use-resource-drag'
import type { ResourceSelection } from '@/app/(product)/_components/workspace/resource-table/use-resource-selection'

type TableColumn = ComponentProps<typeof DataTable>['columns'][number]
type TableRow = ComponentProps<typeof DataTable>['rows'][number]

const NO_TERMS: readonly string[] = []
/** Rows revealed at a time as the reader nears the end of a list held in memory. */
const PAGE_SIZE = 100

/** One of the list's typed columns, after the name. */
export interface ResourceColumn {
  id: string
  label: string
  /** Counts and sizes read against the trailing edge in tabular figures. */
  numeric?: boolean
  /** A short state, such as a document's processing status, held at a status column's width. */
  status?: boolean
  /**
   * Its place in the order the list drops columns as it narrows, 1 first (DataTable's
   * `dropOrder`). A column without one stays beside the name at every width.
   */
  dropOrder?: number
}

/** A folder or a resource. Folders open in place; resources navigate. */
export interface ResourceRow {
  /** Unique across both kinds: a folder's id comes from `folderRowId`. */
  id: string
  name: string
  /** Names the row's controls when its name is long content, such as a chunk's text. */
  label?: string
  /** A folder leads with the folder glyph; no other row has a leading icon (L589–593). */
  folder?: boolean
  pinned?: boolean
  /** Shows a lock after the name, as a locked workflow or folder does. */
  locked?: boolean
  /** Where the row leads. Without it the row runs `onOpen`, as a folder does. */
  href?: string
  onOpen?: () => void
  /** Each column's value, by column id. A missing value reads as an em dash. */
  cells: Readonly<Record<string, ReactNode>>
}

/** The row being renamed in place, from the page's rename session. */
interface RowRename {
  rowId: string
  value: string
  saving: boolean
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
}

interface ResourceTableProps {
  /** Names the list, such as "Tables". */
  label: string
  /** The first column's caption, "Name" unless the rows hold content, such as chunks. */
  nameLabel?: string
  columns: readonly ResourceColumn[]
  rows: readonly ResourceRow[]
  /** Fill a page that never scrolls: the toolbar and column headers hold still as the rows scroll. */
  bounded?: boolean
  /** The tab's search, leading the table's toolbar. */
  search?: ReactNode
  /** Filters, sort and the page's main action, ending the toolbar in that order (L585). */
  controls?: ReactNode
  /** A row's commands, offered from its "…" and on right-click. */
  rowActions?: (row: ResourceRow) => readonly MenuAction[]
  /** What a right-click on the list's background offers, such as New folder. */
  backgroundActions?: readonly MenuAction[]
  selection?: ResourceSelection
  /** Commands on the selection, at the top of the table while rows are selected (L587). */
  bulkActions?: readonly MenuAction[]
  /** The most rows one bulk command accepts; past it the commands rest with the reason. */
  bulkLimit?: number
  /** The count one bulk command reaches when it differs from the rows checked, as a server-wide select all. */
  bulkCount?: number
  rename?: RowRename | null
  drag?: ResourceDrag
  /** Quiet paging from the server: arriving near the end asks for more. */
  loadMore?: { hasMore: boolean; onLoadMore: () => void }
  /** A find-in-list term to mark in names, and the match to bring into view. */
  find?: { query: string; activeId: string | null }
  /** Terms each marked wherever they appear in names, such as a search's words. */
  marks?: readonly string[]
  /** The one line the table shows once its read settles with no rows (L469). */
  empty: string
  /** The rows are still loading: the table holds a blank line in their place, never `empty`. */
  pending?: boolean
}

/**
 * The workspace's resource list (docs/platform-brief.md L573–595): a DataTable whose toolbar is the
 * tab's control bar, with folders leading with their glyph, pinned and locked after the name, a
 * "…" and right-click that open the same commands, the selection's commands at the top, rename in
 * place, drag and drop onto folders, and rows revealed as the reader nears the end.
 */
export function ResourceTable({
  label,
  nameLabel = 'Name',
  columns,
  rows,
  bounded,
  search,
  controls,
  rowActions,
  backgroundActions,
  selection,
  bulkActions,
  bulkLimit,
  bulkCount,
  rename,
  drag,
  loadMore,
  find,
  marks,
  empty,
  pending,
}: ResourceTableProps) {
  const area = useRef<HTMLDivElement>(null)
  const extend = useRef(false)
  const [revealed, setRevealed] = useState(PAGE_SIZE)
  const activeFind = find?.activeId
  const activeIndex = activeFind ? rows.findIndex((row) => row.id === activeFind) : -1
  const shownCount = Math.max(revealed, activeIndex + 1)
  const shown = pending ? [] : rows.slice(0, shownCount)
  const terms = find?.query ? [find.query, ...(marks ?? [])] : (marks ?? NO_TERMS)

  useEffect(() => {
    if (!activeFind) return
    area.current?.querySelector('[data-find-active]')?.scrollIntoView({ block: 'nearest' })
  }, [activeFind])

  const selected = selection?.selected
  const selectedCount = bulkCount ?? selected?.size ?? 0
  const overLimit = bulkLimit !== undefined && selectedCount > bulkLimit
  const limitReason = overLimit ? `Select ${bulkLimit} or fewer` : undefined
  // As in a row's menu, a bulk Delete comes last.
  const destructive = (action: MenuAction) =>
    Number(!action.children && Boolean(action.destructive))
  const orderedBulk = [...(bulkActions ?? [])].sort(
    (left, right) => destructive(left) - destructive(right)
  )

  const tableColumns: TableColumn[] = [
    { key: 'name', label: nameLabel, kind: 'text', primary: true },
    ...columns.map(
      (column): TableColumn => ({
        key: column.id,
        label: column.label,
        kind: column.numeric ? 'number' : column.status ? 'status' : 'text',
        // Every column after the name holds one width, so only the name gives as the list narrows.
        width: column.numeric || column.status ? undefined : 'compact',
        dropOrder: column.dropOrder,
      })
    ),
  ]

  const tableRows = shown.map((row): TableRow => {
    const rowLabel = row.label ?? row.name
    const renaming = rename?.rowId === row.id ? rename : null
    const cells: Record<string, ReactNode> = {
      name: renaming ? (
        <RenameField rename={renaming} name={row.name} />
      ) : (
        <TableLabel
          leading={
            row.folder ? (
              <span className={styles.folder}>
                <Icon name='I100' />
              </span>
            ) : undefined
          }
        >
          <OverflowText text={row.name}>
            <MarkedName name={row.name} terms={terms} active={activeFind === row.id} />
          </OverflowText>
        </TableLabel>
      ),
    }
    for (const column of columns) cells[column.id] = <CellValue value={row.cells[column.id]} />
    return {
      id: row.id,
      values: { name: rowLabel },
      cells,
      href: renaming ? undefined : row.href,
      onOpen: renaming || row.href ? undefined : row.onOpen,
      badges: renaming
        ? undefined
        : [
            ...(row.pinned ? [{ icon: 'I131' as const, label: 'Pinned' }] : []),
            ...(row.locked ? [{ icon: 'lock' as const, label: 'Locked' }] : []),
          ],
      menu: rowActions
        ? {
            label: 'Actions',
            actions: () => rowActions(row),
            onOpenChange: (open) => {
              if (open && selection && !selection.selected.has(row.id)) selection.replace([row.id])
            },
          }
        : undefined,
      drag: drag && {
        ...drag.row(row.id),
        target: drag.targetId === row.id,
        dragged: drag.dragged.has(row.id),
      },
    }
  })

  const hasMoreInMemory = rows.length > shownCount
  const quietPaging = !pending && (hasMoreInMemory || loadMore?.hasMore)

  const content = (
    <div
      ref={area}
      className={styles.area}
      data-bounded={bounded || undefined}
      data-drop-target={drag?.bodyActive || undefined}
      onClickCapture={(event) => {
        extend.current = event.shiftKey
      }}
      onDragOver={drag?.body.onDragOver}
      onDragLeave={drag?.body.onDragLeave}
      onDrop={drag?.body.onDrop}
    >
      <DataTable
        title={label}
        titleHidden
        empty={pending ? '' : empty}
        bounded={bounded}
        search={search}
        toolbarEnd={controls}
        rowActions={Boolean(rowActions)}
        columns={tableColumns}
        rows={tableRows}
        selection={
          selection
            ? {
                selectedIds: [...selection.selected],
                rowLabel: (row) => String(row.values.name ?? ''),
                onChange: (ids) => {
                  const next = new Set(ids)
                  const added = ids.filter((id) => !selection.selected.has(id))
                  const removed = [...selection.selected].filter((id) => !next.has(id))
                  if (added.length === 1 && removed.length === 0)
                    selection.toggle(added[0], true, extend.current)
                  else if (removed.length === 1 && added.length === 0)
                    selection.toggle(removed[0], false, extend.current)
                  else if (next.size === 0) selection.clear()
                  else selection.replace(ids)
                },
                actions: orderedBulk.map((action) =>
                  action.children ? (
                    <Menu
                      key={action.id}
                      label={action.label}
                      icon={null}
                      triggerSize='default'
                      disabled={overLimit}
                      disabledReason={limitReason}
                      actions={action.children}
                    />
                  ) : (
                    <Button
                      key={action.id}
                      variant={action.destructive ? 'destructive' : undefined}
                      disabled={overLimit || action.disabled}
                      disabledReason={limitReason ?? action.disabledReason}
                      onClick={action.onSelect}
                    >
                      {action.label}
                    </Button>
                  )
                ),
              }
            : undefined
        }
      />
      {quietPaging && (
        <ListEnd
          hasMore
          onLoadMore={
            hasMoreInMemory
              ? () => setRevealed((count) => count + PAGE_SIZE)
              : (loadMore?.onLoadMore ?? (() => {}))
          }
        />
      )}
      {drag && <div ref={drag.ghost} className={styles.ghost} aria-hidden='true' />}
    </div>
  )

  return backgroundActions?.length ? (
    <ContextMenu label={`${label} actions`} actions={backgroundActions}>
      {content}
    </ContextMenu>
  ) : (
    content
  )
}

/** A cell's value: text fades at the lane's edge with its full value on hover; none reads as a dash. */
function CellValue({ value }: { value: ReactNode }) {
  if (value === null || value === undefined || value === false || value === '')
    return <span className={styles.muted}>—</span>
  if (typeof value === 'string') return <OverflowText text={value}>{value}</OverflowText>
  return value
}

interface MarkedNameProps {
  name: string
  terms: readonly string[]
  /** The find match brought into view. */
  active: boolean
}

/** A name with each term's matches marked. */
function MarkedName({ name, terms, active }: MarkedNameProps) {
  const needles = terms.map((term) => term.trim()).filter(Boolean)
  const marked =
    needles.length === 0
      ? name
      : name
          .split(new RegExp(`(${needles.map(escapeRegExp).join('|')})`, 'gi'))
          .map((part, index) =>
            index % 2 === 1 ? (
              <mark key={index} className={styles.match}>
                {part}
              </mark>
            ) : (
              part
            )
          )
  return active ? <span data-find-active=''>{marked}</span> : marked
}

function RenameField({ rename, name }: { rename: RowRename; name: string }) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  return (
    <span
      className={styles.rename}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          rename.onSubmit()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          rename.onCancel()
        }
      }}
    >
      <Input
        label={`Rename ${name}`}
        placeholder={name}
        value={rename.value}
        onChange={rename.onChange}
        onBlur={rename.onSubmit}
        disabled={rename.saving}
        autoComplete='off'
        spellCheck={false}
        inputRef={input}
      />
    </span>
  )
}

interface OwnerCellProps {
  name: string
  image?: string | null
}

/** A person in a value cell: their photo beside their name. */
export function OwnerCell({ name, image }: OwnerCellProps) {
  return (
    <TableLabel leading={<Avatar name={name} src={image ?? undefined} size='inline' decorative />}>
      {name}
    </TableLabel>
  )
}
