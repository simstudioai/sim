import { createContext, useContext } from 'react'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'

/**
 * Why the enclosing sub-block is read-only (`Workflow is locked`, `Set Account first`, the
 * connection pause), set by `SubBlock` from its dependency gate so a card list names the real cause.
 */
export const ReadOnlyReasonContext = createContext<string | undefined>(undefined)

/**
 * Why a control inside a read-only sub-block is disabled: the sub-block's own reason, else the
 * connection pause, else a lock.
 */
export function useReadOnlyReason(): string {
  const { editPausedReason } = useUserPermissionsContext()
  return useContext(ReadOnlyReasonContext) ?? editPausedReason ?? 'Block is locked'
}

/** Whether a card list's row controls show, and why they are disabled. */
export interface CardRowEditing {
  hidden: boolean
  blockedReason: string | undefined
}

/**
 * A card row's Add and Delete controls: left out of a preview and for a viewer whose role can't
 * edit; otherwise shown, and disabled with the sub-block's read-only reason.
 */
export function useCardRowEditing(isPreview: boolean, isReadOnly: boolean): CardRowEditing {
  const { hasEditRole } = useUserPermissionsContext()
  const readOnlyReason = useReadOnlyReason()
  return {
    hidden: isPreview || !hasEditRole,
    blockedReason: isReadOnly ? readOnlyReason : undefined,
  }
}
