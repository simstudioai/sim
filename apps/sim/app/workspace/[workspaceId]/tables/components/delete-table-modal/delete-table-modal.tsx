'use client'

import type { ComponentProps } from 'react'
import { ChipConfirmModal } from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'

interface DeleteTableModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The table's name; "table" while it is unknown. */
  name: string | undefined
  rowCount: number
  confirm: ComponentProps<typeof ChipConfirmModal>['confirm']
}

/**
 * The one consequence line for deleting tables, single or bulk: `Its 5 rows are deleted too`,
 * `Their 40 rows are deleted too`, then where to restore them. The name is in the title.
 */
export function tableDeletionText(rowCount: number, tableCount = 1): string {
  const one = tableCount === 1
  const restore = `You can restore ${one ? 'it' : 'them'} from Recently deleted in Settings`
  if (rowCount === 0) return restore
  const rows = `${formatCount(rowCount)} ${rowCount === 1 ? 'row' : 'rows'}`
  return `${one ? 'Its' : 'Their'} ${rows} ${rowCount === 1 ? 'is' : 'are'} deleted too. ${restore}`
}

/** Confirms deleting a table, naming its rows the way the knowledge-base delete names documents. */
export function DeleteTableModal({
  open,
  onOpenChange,
  name,
  rowCount,
  confirm,
}: DeleteTableModalProps) {
  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${name ?? 'table'}`}
      defaultAction='dismiss'
      text={tableDeletionText(rowCount)}
      confirm={confirm}
    />
  )
}
