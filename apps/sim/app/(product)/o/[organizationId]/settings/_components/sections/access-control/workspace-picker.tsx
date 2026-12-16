'use client'

import { Combobox } from '@sim/emcn/combobox'
import {
  type PermissionGroupWorkspaceRef,
  useWorkspacePicker,
} from '@/app/(product)/_lib/data/access-control'

interface WorkspacePickerProps {
  organizationId: string
  /** The selected workspaces; their names label selections no loaded page holds. */
  value: readonly PermissionGroupWorkspaceRef[]
  onValueChange: (workspaces: PermissionGroupWorkspaceRef[]) => void
  /** The default group, which governs every workspace and picks none. */
  isDefault: boolean
}

/** The workspaces a permission group governs, searched and paged on the server. */
export function WorkspacePicker({
  organizationId,
  value,
  onValueChange,
  isDefault,
}: WorkspacePickerProps) {
  const picker = useWorkspacePicker(organizationId, value)
  return (
    <Combobox
      multiple
      label='Workspaces'
      searchLabel='Search workspaces…'
      placeholder={isDefault ? 'All workspaces' : 'Select workspaces…'}
      options={picker.options}
      value={isDefault ? [] : value.map((workspace) => workspace.id)}
      selectedLabels={picker.selectedLabels}
      onValueChange={(ids) => onValueChange(picker.resolve(ids))}
      onOpenChange={picker.setOpen}
      disabled={isDefault}
      search={{
        query: picker.query,
        onQueryChange: (query, { reason }) => {
          if (reason !== 'item-press') picker.setQuery(query)
        },
        hasMore: picker.hasMore,
        loading: picker.loading,
        error: picker.error,
        onLoadMore: picker.loadMore,
        onRetry: picker.retry,
        emptyMessage: picker.searching
          ? 'No workspaces found'
          : 'This organization has no workspaces',
      }}
    />
  )
}
