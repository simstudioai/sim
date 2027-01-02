'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipModalField } from '@sim/emcn'
import { formatDate } from '@sim/utils/formatting'

interface DeleteWorkspaceConfirmProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The workspace's name: the title names it and the person types it to confirm. */
  name: string
  /** When the workspace is already scheduled for deletion, the date it would otherwise go. */
  deletesAt?: string | null
  /** The delete itself; the confirm stays pending until it settles and shows a refusal inline. */
  onConfirm: () => Promise<unknown>
}

/**
 * The one confirm for deleting a workspace, from its own settings or an organization's list:
 * the delete can't be undone, so the person types the workspace's name before Delete enables.
 */
export function DeleteWorkspaceConfirm({
  open,
  onOpenChange,
  name,
  deletesAt,
  onConfirm,
}: DeleteWorkspaceConfirmProps) {
  const [typedName, setTypedName] = useState('')
  if (!open && typedName) setTypedName('')

  const when = deletesAt ? ` now instead of on ${formatDate(new Date(deletesAt))}` : ''

  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${name}`}
      defaultAction='none'
      text={`All its workflows, tables, files, logs, and knowledge bases are deleted${when}. This cannot be undone`}
      confirm={{
        label: 'Delete',
        onClick: onConfirm,
        pendingLabel: 'Deleting…',
        disabled: typedName !== name,
      }}
    >
      <ChipModalField
        type='input'
        required
        title={
          <span>
            Type&nbsp;
            <span className='text-[var(--text-primary)]'>{name}</span>
            &nbsp;to confirm
          </span>
        }
        value={typedName}
        onChange={setTypedName}
      />
    </ChipConfirmModal>
  )
}
