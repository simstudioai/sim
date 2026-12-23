'use client'

import type { ComponentProps } from 'react'
import { ChipConfirmModal } from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'

interface DeleteTableModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The table's name; "this table" while it is unknown. */
  name: string | undefined
  rowCount: number
  confirm: ComponentProps<typeof ChipConfirmModal>['confirm']
}

/** Confirms deleting a table, naming its rows the way the knowledge-base delete names documents. */
export function DeleteTableModal({
  open,
  onOpenChange,
  name,
  rowCount,
  confirm,
}: DeleteTableModalProps) {
  const table = { text: name ?? 'this table', bold: true }
  const lead =
    rowCount === 0
      ? [table]
      : [rowCount === 1 ? 'The 1 row in ' : `All ${formatCount(rowCount)} rows in `, table]
  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={onOpenChange}
      title='Delete table'
      defaultAction='dismiss'
      text={[...lead, ' is deleted. You can restore it from Recently deleted in Settings']}
      confirm={confirm}
    />
  )
}
