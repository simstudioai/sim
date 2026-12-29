'use client'

import { cn, focusRingClass } from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import { ResourceSelectionActions } from '@/app/workspace/[workspaceId]/components/resource/components/selection-actions'
import { toggleEnabledAction } from '@/app/workspace/[workspaceId]/components/row-actions'

/** Selection commands for documents and chunks; the page shows checkboxes only to an editor. */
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
                  focusRingClass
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
                  focusRingClass
                )}
              >
                Clear
              </button>
            </>
          )}
        </>
      }
      actions={[
        ...(disabledCount > 0 && onEnable ? [toggleEnabledAction({ enable: true }, onEnable)] : []),
        ...(enabledCount > 0 && onDisable
          ? [toggleEnabledAction({ enable: false }, onDisable)]
          : []),
      ]}
      onDelete={onDelete}
    />
  )
}
