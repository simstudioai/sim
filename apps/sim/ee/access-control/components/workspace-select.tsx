'use client'

import { useState } from 'react'
import { ChipCombobox, type ChipModalFieldAria, type ComboboxOption, cn } from '@sim/emcn'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  type PermissionGroupWorkspaceRef,
  useOrganizationWorkspacePicker,
} from '@/ee/access-control/hooks/permission-groups'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

interface WorkspaceSelectProps extends ChipModalFieldAria {
  'aria-label'?: string
  organizationId: string
  /** The selected workspaces; they label and list selections that no loaded page holds. */
  selected: PermissionGroupWorkspaceRef[]
  onChange: (workspaces: PermissionGroupWorkspaceRef[]) => void
  disabled?: boolean
  fullWidth?: boolean
  className?: string
  /**
   * When false, the "All workspaces" reset option is hidden and an empty
   * selection reads as a prompt. Non-default groups must target ≥1 workspace.
   */
  allowAllWorkspaces?: boolean
}

/**
 * Workspace scope multi-select that searches the organization's workspaces on the server and
 * loads them a page at a time, however many there are. With `allowAllWorkspaces` an empty
 * selection reads as "All workspaces" (the default group); otherwise it prompts for a selection,
 * since non-default groups must target specific workspaces.
 */
export function WorkspaceSelect({
  organizationId,
  selected,
  onChange,
  disabled = false,
  fullWidth = false,
  className,
  allowAllWorkspaces = true,
  ...fieldAria
}: WorkspaceSelectProps) {
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const term = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const query = useOrganizationWorkspacePicker(organizationId, term, { enabled: open })
  const waiting = search.trim() !== term || query.isPlaceholderData
  const loaded =
    waiting || query.isRefetchError
      ? []
      : (query.data?.pages.flatMap((page) => page.workspaces) ?? [])
  const loadedIds = new Set(loaded.map((workspace) => workspace.id))
  /** Selected workspaces no loaded page holds lead the list, so they can be unticked; a search
   * hides them, since the server decides what matches. */
  const searching = search.trim() !== ''
  const options: ComboboxOption[] = [
    ...selected
      .filter((workspace) => !loadedIds.has(workspace.id))
      .map((workspace) => ({ value: workspace.id, label: workspace.name, hidden: searching })),
    ...loaded.map((workspace) => ({ value: workspace.id, label: workspace.name })),
  ]
  const known = new Map([...selected, ...loaded].map((workspace) => [workspace.id, workspace]))

  return (
    <ChipCombobox
      {...fieldAria}
      multiSelect
      options={options}
      multiSelectValues={selected.map((workspace) => workspace.id)}
      onMultiSelectChange={(ids) => onChange(ids.flatMap((id) => known.get(id) ?? []))}
      placeholder={allowAllWorkspaces ? 'All workspaces' : 'Select workspaces...'}
      showAllOption={allowAllWorkspaces}
      allOptionLabel='All workspaces'
      searchable
      searchMode='server'
      onSearchChange={setSearch}
      onOpenChange={setOpen}
      searchPlaceholder='Search workspaces...'
      isLoading={waiting || query.isPending}
      hasMore={query.hasNextPage}
      isLoadingMore={query.isFetchingNextPage}
      onLoadMore={() => void query.fetchNextPage()}
      error={query.error?.message}
      emptyMessage={term ? 'No workspaces found' : 'This organization has no workspaces'}
      disabled={disabled}
      align={fullWidth ? 'start' : 'end'}
      dropdownWidth={fullWidth ? 'trigger' : 256}
      className={cn(!fullWidth && 'w-auto max-w-[256px]', className)}
    />
  )
}
