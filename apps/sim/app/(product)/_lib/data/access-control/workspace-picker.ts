'use client'

import { useState } from 'react'
import { getErrorMessage } from '@sim/utils/errors'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  type PermissionGroupWorkspaceRef,
  useOrganizationWorkspacePicker,
} from '@/ee/access-control/hooks/permission-groups'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

/**
 * The permission-group workspace picker: the organization's live workspaces a page at a time,
 * searched on the server, read only once the picker opens. Selected workspaces no loaded page
 * holds lead the list while nothing is searched, so they can still be unticked.
 */
export function useWorkspacePicker(
  organizationId: string,
  selected: readonly PermissionGroupWorkspaceRef[]
) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const term = useSearchFilterValue(query, SEARCH_DEBOUNCE_MS).trim()
  const pages = useOrganizationWorkspacePicker(organizationId, term, { enabled: open })
  const waiting = query.trim() !== term || pages.isPlaceholderData
  const loaded =
    waiting || pages.isRefetchError
      ? []
      : (pages.data?.pages.flatMap((page) => page.workspaces) ?? [])
  const loadedIds = new Set(loaded.map((workspace) => workspace.id))
  const unloaded = query.trim() ? [] : selected.filter((workspace) => !loadedIds.has(workspace.id))
  const known = new Map([...selected, ...loaded].map((workspace) => [workspace.id, workspace]))

  return {
    query,
    setQuery,
    setOpen,
    searching: term !== '',
    options: [...unloaded, ...loaded].map((workspace) => ({
      value: workspace.id,
      label: workspace.name,
    })),
    selectedLabels: Object.fromEntries(selected.map((workspace) => [workspace.id, workspace.name])),
    /** The picked ids as workspaces, named from the selection and the loaded pages. */
    resolve: (ids: readonly string[]) => ids.flatMap((id) => known.get(id) ?? []),
    loading: waiting || pages.isPending || pages.isFetchingNextPage,
    hasMore: pages.hasNextPage,
    loadMore: () => void pages.fetchNextPage(),
    error: pages.error ? getErrorMessage(pages.error, 'Failed to load workspaces') : undefined,
    retry: () => void pages.refetch(),
  }
}
