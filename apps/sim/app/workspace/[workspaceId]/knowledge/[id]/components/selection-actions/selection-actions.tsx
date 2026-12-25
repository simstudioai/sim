'use client'

import { cn, focusRingOutsetClass } from '@sim/emcn'
import { Ban, Circle } from '@sim/emcn/icons'
import { formatCount } from '@sim/utils/formatting'
import { ResourceSelectionActions } from '@/app/workspace/[workspaceId]/components/resource/components/selection-actions'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'

interface KnowledgeSelectionActionsProps {
  selectedCount: number
  onEnable?: () => void
  onDisable?: () => void
  onDelete?: () => void
  enabledCount?: number
  disabledCount?: number
  isLoading?: boolean
  totalCount?: number
  isAllPageSelected?: boolean
  isAllSelected?: boolean
  onSelectAll?: () => void
  onClearSelectAll?: () => void
}

export function KnowledgeSelectionActions({
  selectedCount,
  onEnable,
  onDisable,
  onDelete,
  enabledCount = 0,
  disabledCount = 0,
  isLoading = false,
  totalCount = 0,
  isAllPageSelected = false,
  isAllSelected = false,
  onSelectAll,
  onClearSelectAll,
}: KnowledgeSelectionActionsProps) {
  const { hasEditRole, editPausedReason } = useUserPermissionsContext()
  const paused = { disabled: Boolean(editPausedReason), disabledReason: editPausedReason }
  const showSelectAllOption =
    isAllPageSelected && !isAllSelected && totalCount > selectedCount && onSelectAll
  const count = isAllSelected ? totalCount : selectedCount

  return (
    <ResourceSelectionActions
      selectedCount={count}
      isLoading={isLoading}
      label={
        <>
          {formatCount(count)} selected
          {showSelectAllOption && (
            <>
              {' · '}
              <button
                type='button'
                onClick={onSelectAll}
                className={cn(
                  'rounded-sm text-[var(--brand-blue)] hover-hover:underline',
                  focusRingOutsetClass
                )}
              >
                Select all
              </button>
            </>
          )}
          {isAllSelected && onClearSelectAll && (
            <>
              {' · '}
              <button
                type='button'
                onClick={onClearSelectAll}
                className={cn(
                  'rounded-sm text-[var(--brand-blue)] hover-hover:underline',
                  focusRingOutsetClass
                )}
              >
                Clear
              </button>
            </>
          )}
        </>
      }
      actions={[
        ...(disabledCount > 0 && onEnable && hasEditRole
          ? [{ id: 'enable', icon: Circle, label: 'Enable', onClick: onEnable, ...paused }]
          : []),
        ...(enabledCount > 0 && onDisable && hasEditRole
          ? [{ id: 'disable', icon: Ban, label: 'Disable', onClick: onDisable, ...paused }]
          : []),
      ]}
      onDelete={hasEditRole ? onDelete : undefined}
      editPausedReason={editPausedReason}
    />
  )
}
