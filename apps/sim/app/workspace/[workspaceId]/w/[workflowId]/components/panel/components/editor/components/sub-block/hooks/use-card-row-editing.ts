import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'

/** Whether a card list's row controls show, and why they are disabled. */
export interface CardRowEditing {
  hidden: boolean
  blockedReason: string | undefined
}

/**
 * A card row's Add and Delete controls: left out of a preview and for a viewer whose role can't
 * edit; otherwise shown, and disabled with a reason while the block is read-only (locked, or the
 * connection is down).
 */
export function useCardRowEditing(isPreview: boolean, isReadOnly: boolean): CardRowEditing {
  const { hasEditRole, editPausedReason } = useUserPermissionsContext()
  return {
    hidden: isPreview || !hasEditRole,
    blockedReason: isReadOnly ? (editPausedReason ?? 'Block is locked') : undefined,
  }
}
