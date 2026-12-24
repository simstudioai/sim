'use client'

import type { ComponentProps } from 'react'
import { ChipConfirmModal, type ChipConfirmTextSegment } from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'

interface DeleteTableModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The table's name; "this table" while it is unknown. */
  name: string | undefined
  rowCount: number
  confirm: ComponentProps<typeof ChipConfirmModal>['confirm']
}

/**
 * The one sentence for deleting tables, single or bulk: `{name} and its 5 rows are deleted`,
 * `{3 tables} and their 40 rows are deleted`, or `{name} is deleted` when there are no rows.
 */
export function tableDeletionText(
  label: string,
  rowCount: number,
  tableCount = 1
): ChipConfirmTextSegment[] {
  const one = tableCount === 1
  const rows =
    rowCount === 0
      ? one
        ? ' is deleted'
        : ' are deleted'
      : ` and ${one ? 'its' : 'their'} ${formatCount(rowCount)} ${rowCount === 1 ? 'row' : 'rows'} are deleted`
  return [
    { text: label, bold: true },
    `${rows}. You can restore ${one ? 'it' : 'them'} from Recently deleted in Settings`,
  ]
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
      title='Delete table'
      defaultAction='dismiss'
      text={tableDeletionText(name ?? 'this table', rowCount)}
      confirm={confirm}
    />
  )
}
