import type { BreadcrumbItem } from '@sim/emcn/breadcrumbs'
import type { MenuAction } from '@sim/emcn/menu'
import { type ChainFolder, folderChain } from '@/app/(product)/_lib/folder-chain'

/** A list's remembered sort and filters, as the preferences store hands them back. */
export interface ListPreference {
  sort: { column: string; direction: 'asc' | 'desc' }
  filters: Readonly<Record<string, readonly string[]>>
}

interface SearchValues {
  toString(): string
}

/**
 * The list's own URL opened at `folderId`. Opening a folder ends a search, since the search spanned
 * every folder, but keeps the filters and sort the reader chose.
 */
export function folderHref(pathname: string, search: SearchValues, folderId: string | null) {
  const query = new URLSearchParams(search.toString())
  query.delete('search')
  if (folderId) query.set('folderId', folderId)
  else query.delete('folderId')
  const rest = query.toString()
  return rest ? `${pathname}?${rest}` : pathname
}

/**
 * Where an open folder sits: the list's root, then each folder down to it, every one a link that also
 * accepts dragged rows.
 */
export function folderTrail(options: {
  rootLabel: string
  chain: readonly { id: string; name: string }[]
  hrefFor: (folderId: string | null) => string
  drop?: (folderId: string | null) => BreadcrumbItem['drop']
}): BreadcrumbItem[] {
  return [
    {
      id: 'root',
      label: options.rootLabel,
      href: options.hrefFor(null),
      drop: options.drop?.(null),
    },
    ...options.chain.map((folder) => ({
      id: folder.id,
      label: folder.name,
      href: options.hrefFor(folder.id),
      drop: options.drop?.(folder.id),
    })),
  ]
}

/**
 * Where an open record sits: the list's root, its folders, then the record, with `href` when something
 * inside it is open. The root shows at once; the rest joins it in one step, once both the record and
 * its folders are read, so a crumb never moves as another arrives before it.
 */
export function recordTrail(options: {
  rootLabel: string
  record: { id: string; label: string; folderId?: string | null; href?: string } | null | undefined
  folders: { data?: Readonly<Record<string, ChainFolder>>; isPending: boolean }
  hrefFor: (folderId: string | null) => string
}): BreadcrumbItem[] {
  const { rootLabel, record, folders, hrefFor } = options
  const located = record && !(record.folderId && folders.isPending) ? record : null
  return [
    ...folderTrail({ rootLabel, chain: folderChain(folders.data, located?.folderId), hrefFor }),
    ...(located ? [{ id: located.id, label: located.label, href: located.href }] : []),
  ]
}

/**
 * The sort menu's rows: one per column, then the order. A new column starts newest or largest
 * first, as legacy's sort does; choosing the order flips the active column.
 */
export function sortActions(options: {
  columns: readonly { id: string; label: string }[]
  sort: string
  dir: 'asc' | 'desc'
  onSort: (column: string, direction: 'asc' | 'desc') => void
}): MenuAction[] {
  return [
    ...options.columns.map(
      (column, index): MenuAction => ({
        id: column.id,
        label: column.label,
        headingBefore: index === 0 ? 'Sort by' : undefined,
        checked: options.sort === column.id,
        onSelect: () =>
          options.onSort(column.id, options.sort === column.id ? options.dir : 'desc'),
      })
    ),
    {
      id: 'asc',
      label: 'Ascending',
      icon: 'I023',
      headingBefore: 'Order',
      separatorBefore: true,
      checked: options.dir === 'asc',
      onSelect: () => options.onSort(options.sort, 'asc'),
    },
    {
      id: 'desc',
      label: 'Descending',
      icon: 'I102',
      checked: options.dir === 'desc',
      onSelect: () => options.onSort(options.sort, 'desc'),
    },
  ]
}
