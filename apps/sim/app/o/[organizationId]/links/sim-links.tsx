'use client'

import { type MouseEvent, useCallback, useMemo, useState } from 'react'
import { Avatar, ChipConfirmModal } from '@sim/emcn'
import { useQueryStates } from 'nuqs'
import { QueryLoadError, ResourceNoResults } from '@/components/resource-states'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { SimLink } from '@/lib/api/contracts/sim-links'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { SIM_FOR_CHROME_URL } from '@/lib/navigation/browser-extension'
import { simLinkPath, simLinkUrl } from '@/lib/navigation/paths'
import { SIM_LINK_SEARCH_MAX_LENGTH, toSimLinkName } from '@/lib/sim-links/validation'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  INSTALL_EXTENSION_ACTION,
  NEW_SIM_LINK_ACTION,
  SIM_LINK_ACCESS_LABELS,
  SIM_LINK_COLUMNS,
  SIM_LINKS_SEARCH_PLACEHOLDER,
} from '@/app/o/[organizationId]/links/columns'
import {
  simLinksParsers,
  simLinksSortParams,
  simLinksUrlKeys,
} from '@/app/o/[organizationId]/links/search-params'
import { SimLinkContextMenu } from '@/app/o/[organizationId]/links/sim-link-context-menu'
import { SimLinkIcon } from '@/app/o/[organizationId]/links/sim-link-icon'
import { SimLinkModal } from '@/app/o/[organizationId]/links/sim-link-modal'
import type {
  SearchConfig,
  SortConfig,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { timeCell } from '@/app/workspace/[workspaceId]/components/resource/components/time-cell'
import {
  Resource,
  type ResourceRow,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { copyWithToast } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useDeleteSimLink, useSimLinks } from '@/hooks/queries/sim-links'
import { useContextMenu } from '@/hooks/use-context-menu'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useUrlSort } from '@/hooks/use-url-sort'

const SORT_OPTIONS = [
  { id: 'name', label: 'Name' },
  { id: 'popular', label: 'Most opened' },
] as const

/**
 * The link's limits beyond the default (listed, and editable by any member), in the
 * same words as the form's Access options.
 */
function accessLabel(link: SimLink): string | null {
  const limits = [
    link.unlisted && SIM_LINK_ACCESS_LABELS.unlisted,
    link.restrictEdit && SIM_LINK_ACCESS_LABELS.restrictEdit,
  ].filter(Boolean)
  return limits.length ? limits.join(' · ') : null
}

/** Access stays out of the table until a loaded link has a limit, so it's never a blank column. */
const SIM_LINK_COLUMNS_WITHOUT_ACCESS = SIM_LINK_COLUMNS.filter((column) => column.id !== 'access')

function openLink(name: string) {
  window.open(simLinkPath(name), '_blank', 'noopener,noreferrer')
}

async function copyLink(name: string) {
  await copyWithToast(simLinkUrl(window.location.origin, name), 'link')
}

interface SimLinksProps {
  organizationId: string
}

/** Every Sim link the viewer may browse, in the shared resource table. */
export function SimLinks({ organizationId }: SimLinksProps) {
  const { hosted } = useDeploymentShape()
  const [{ search, create }, setView] = useQueryStates(simLinksParsers, simLinksUrlKeys)
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setView({ search: value }, options)
  )
  const debouncedSearch = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS)
  const { sort, dir, activeSort, onSort, onClear } = useUrlSort(simLinksSortParams, simLinksUrlKeys)
  const query = debouncedSearch.trim()
  const links = useSimLinks(organizationId, query, sort, dir)
  const remove = useDeleteSimLink(organizationId)
  const contextMenu = useContextMenu()
  const [menuLinkId, setMenuLinkId] = useState<string | null>(null)
  const [editing, setEditing] = useState<SimLink | null>(null)
  const [deleting, setDeleting] = useState<SimLink | null>(null)

  const loadBlocked = isBlockingQueryError(links)
  const data = loadBlocked ? undefined : links.data
  const loaded = useMemo(() => data?.pages.flatMap((page) => page.links) ?? [], [data])
  const linksById = useMemo(() => new Map(loaded.map((link) => [link.id, link])), [loaded])
  const menuLink = menuLinkId ? linksById.get(menuLinkId) : undefined
  // A row can leave the results while its menu is open; forgetting it keeps the menu from
  // reappearing at the old position when the row comes back.
  if (menuLinkId && !menuLink) setMenuLinkId(null)

  const rows: ResourceRow[] = useMemo(
    () =>
      loaded.map((link) => ({
        id: link.id,
        cells: {
          name: { icon: <SimLinkIcon url={link.url} />, label: link.name },
          destination: { label: link.url },
          description: { label: link.description },
          owner: link.createdBy
            ? {
                icon: (
                  <Avatar
                    size='xs'
                    name={link.createdBy.name}
                    src={link.createdBy.image}
                    aria-hidden
                  />
                ),
                label: link.createdBy.name,
              }
            : { label: null },
          access: { label: accessLabel(link) },
          updated: timeCell(link.updatedAt),
        },
      })),
    [loaded]
  )

  const searchConfig: SearchConfig = {
    value: search,
    maxLength: SIM_LINK_SEARCH_MAX_LENGTH,
    onChange: setSearch,
    onClearAll: () => setSearch(''),
    placeholder: SIM_LINKS_SEARCH_PLACEHOLDER,
  }
  const sortConfig: SortConfig = { options: SORT_OPTIONS, active: activeSort, onSort, onClear }
  const startCreate = () => void setView({ create: '' })
  const { fetchNextPage } = links
  const { handleContextMenu } = contextMenu
  // Rows are memoized, so stable handlers keep a keystroke from re-rendering every row.
  const openRow = useCallback(
    (id: string) => {
      const link = linksById.get(id)
      if (link) openLink(link.name)
    },
    [linksById]
  )
  const openRowMenu = useCallback(
    (event: MouseEvent, id: string) => {
      if (!linksById.has(id)) return
      setMenuLinkId(id)
      handleContextMenu(event)
    },
    [linksById, handleContextMenu]
  )
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage])

  const showEmptyState = Boolean(data) && !links.error
  const hasAccessLimits = loaded.some((link) => link.unlisted || link.restrictEdit)

  return (
    <Resource>
      <Resource.Header title='Links' />
      <Resource.Options
        search={searchConfig}
        sort={sortConfig}
        actions={[
          ...(hosted
            ? [
                {
                  ...INSTALL_EXTENSION_ACTION,
                  onSelect: () => window.open(SIM_FOR_CHROME_URL, '_blank', 'noopener,noreferrer'),
                },
              ]
            : []),
          { ...NEW_SIM_LINK_ACTION, id: 'create', onSelect: startCreate },
        ]}
      />
      {links.error && (loadBlocked || !links.isFetchNextPageError) && (
        <QueryLoadError query={links} fallback="Couldn't load links" />
      )}
      <Resource.Table
        columns={hasAccessLimits ? SIM_LINK_COLUMNS : SIM_LINK_COLUMNS_WITHOUT_ACCESS}
        rows={rows}
        virtualized
        onRowClick={openRow}
        onRowContextMenu={openRowMenu}
        onLoadMore={loadMore}
        hasMore={links.hasNextPage}
        isLoadingMore={links.isFetchingNextPage}
        isFetching={links.isFetching}
        loadMoreFailed={links.isFetchNextPageError}
        emptyState={
          showEmptyState &&
          (query ? (
            <ResourceNoResults
              noun='links'
              search={query}
              filterCount={0}
              onClear={() => setSearch('')}
            />
          ) : (
            'No links yet'
          ))
        }
      />
      {menuLink && (
        <SimLinkContextMenu
          isOpen={contextMenu.isOpen}
          position={contextMenu.position}
          onClose={contextMenu.closeMenu}
          onOpen={() => openLink(menuLink.name)}
          onCopyLink={() => void copyLink(menuLink.name)}
          onEdit={menuLink.canEdit ? () => setEditing(menuLink) : undefined}
          onDelete={menuLink.canEdit ? () => setDeleting(menuLink) : undefined}
        />
      )}
      {create !== null && (
        <SimLinkModal
          key={create}
          organizationId={organizationId}
          initialName={toSimLinkName(create)}
          onClose={() => void setView({ create: null })}
        />
      )}
      {editing && (
        <SimLinkModal
          key={editing.id}
          organizationId={organizationId}
          link={editing}
          onClose={() => setEditing(null)}
        />
      )}
      <ChipConfirmModal
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        title={`Delete ${deleting?.name ?? 'link'}`}
        text='It stops working for everyone in your organization'
        confirm={{
          label: 'Delete',
          pendingLabel: 'Deleting…',
          onClick: () => deleting && remove.mutateAsync(deleting.id),
        }}
      />
    </Resource>
  )
}
