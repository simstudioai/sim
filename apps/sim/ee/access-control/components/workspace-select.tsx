'use client'

import { useState } from 'react'
import { ChipCombobox, type ChipModalFieldAria, cn, type ComboboxOption } from '@sim/emcn'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  type PermissionGroupWorkspaceRef,
  useOrganizationWorkspacePicker,
} from '@/ee/access-control/hooks/permission-groups'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

/**
 * The organization's live workspaces matching what the user typed, a page at a time, read only
 * while the picker is open. Selected workspaces no loaded page holds lead the options, so they stay
 * labelled and can be unticked; a search hides them, since the server decides what matches.
 */
function useWorkspacePickerOptions(
  organizationId: string,
  selected: PermissionGroupWorkspaceRef[],
  claimedBy?: ReadonlyMap<string, string>
) {
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const typed = search.trim()
  const term = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const query = useOrganizationWorkspacePicker(organizationId, term, { enabled: open })
  const waiting = typed !== term || query.isPlaceholderData
  const loaded =
    waiting || query.isRefetchError
      ? []
      : (query.data?.pages.flatMap((page) => page.workspaces) ?? [])
  const loadedIds = new Set(loaded.map((workspace) => workspace.id))
  const selectedIds = new Set(selected.map((workspace) => workspace.id))
  const options: ComboboxOption[] = [
    ...selected
      .filter((workspace) => !loadedIds.has(workspace.id))
      .map((workspace) => ({ value: workspace.id, label: workspace.name, hidden: typed !== '' })),
    ...loaded.map((workspace) => {
      const owner = selectedIds.has(workspace.id) ? undefined : claimedBy?.get(workspace.id)
      return owner
        ? { value: workspace.id, label: workspace.name, detail: `In ${owner}`, disabled: true }
        : { value: workspace.id, label: workspace.name }
    }),
  ]
  const known = new Map([...selected, ...loaded].map((workspace) => [workspace.id, workspace]))
  return {
    options,
    known,
    searchProps: {
      searchable: true,
      searchMode: 'server',
      onSearchChange: setSearch,
      onOpenChange: setOpen,
      searchPlaceholder: 'Search workspaces...',
      isLoading: waiting || query.isPending,
      hasMore: query.hasNextPage,
      isLoadingMore: query.isFetchingNextPage,
      onLoadMore: () => void query.fetchNextPage(),
      error: query.error?.message,
      emptyMessage: term ? 'No workspaces found' : 'This organization has no workspaces',
    } as const,
  }
}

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
  /** Workspace id → the name of another group already listing it; those cannot be picked. */
  claimedBy?: ReadonlyMap<string, string>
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
  claimedBy,
  ...fieldAria
}: WorkspaceSelectProps) {
  const { options, known, searchProps } = useWorkspacePickerOptions(
    organizationId,
    selected,
    claimedBy
  )

  return (
    <ChipCombobox
      {...fieldAria}
      {...searchProps}
      multiSelect
      options={options}
      multiSelectValues={selected.map((workspace) => workspace.id)}
      onMultiSelectChange={(ids) => onChange(ids.flatMap((id) => known.get(id) ?? []))}
      placeholder={allowAllWorkspaces ? 'All workspaces' : 'Select workspaces...'}
      showAllOption={allowAllWorkspaces}
      allOptionLabel='All workspaces'
      disabled={disabled}
      align={fullWidth ? 'start' : 'end'}
      dropdownWidth={fullWidth ? 'trigger' : 256}
      className={cn(!fullWidth && 'w-auto max-w-[256px]', className)}
    />
  )
}

interface WorkspacePickerProps {
  'aria-label'?: string
  organizationId: string
  selected: PermissionGroupWorkspaceRef | null
  onChange: (workspace: PermissionGroupWorkspaceRef) => void
  placeholder: string
  disabled?: boolean
}

/** Picks one workspace through the same server search and paging as {@link WorkspaceSelect}. */
export function WorkspacePicker({
  organizationId,
  selected,
  onChange,
  placeholder,
  disabled = false,
  ...aria
}: WorkspacePickerProps) {
  const { options, known, searchProps } = useWorkspacePickerOptions(
    organizationId,
    selected ? [selected] : []
  )

  return (
    <ChipCombobox
      {...aria}
      {...searchProps}
      options={options}
      value={selected?.id ?? ''}
      onChange={(id) => {
        const workspace = known.get(id)
        if (workspace) onChange(workspace)
      }}
      placeholder={placeholder}
      disabled={disabled}
      align='start'
      dropdownWidth={256}
      className='w-auto max-w-[256px]'
    />
  )
}
