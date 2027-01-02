'use client'

import React from 'react'
import { Checkbox, Chip, cn, focusRingClass } from '@sim/emcn'
import { Lock, Plus } from '@sim/emcn/icons'
import { ADD_COL_WIDTH, CELL_HEADER_CHECKBOX, COL_WIDTH } from './constants'
import type { DisplayColumn } from './types'

export const TableColGroup = React.memo(function TableColGroup({
  columns,
  columnWidths,
  checkboxColWidth,
}: {
  columns: DisplayColumn[]
  columnWidths: Record<string, number>
  checkboxColWidth: number
}) {
  return (
    <colgroup>
      <col style={{ width: checkboxColWidth }} />
      {columns.map((col) => (
        <col key={col.key} style={{ width: columnWidths[col.key] ?? COL_WIDTH }} />
      ))}
      <col style={{ width: ADD_COL_WIDTH }} />
    </colgroup>
  )
})

/** The header's select-all box; a grid with no rows has nothing to select, so its cell stays blank. */
export const SelectAllCheckbox = React.memo(function SelectAllCheckbox({
  checked,
  onCheckedChange,
  numRegionWidth,
  hasRows,
}: {
  checked: boolean | 'indeterminate'
  onCheckedChange: () => void
  numRegionWidth: number
  hasRows: boolean
}) {
  if (!hasRows) {
    return (
      <th className={CELL_HEADER_CHECKBOX}>
        <div style={{ width: numRegionWidth }} />
      </th>
    )
  }
  return (
    <th
      className={cn(CELL_HEADER_CHECKBOX, 'cursor-pointer')}
      onMouseDown={(e) => {
        if (e.button !== 0) return
        onCheckedChange()
      }}
    >
      <div
        role='checkbox'
        aria-checked={checked === 'indeterminate' ? 'mixed' : checked}
        aria-label='Select all rows'
        tabIndex={0}
        className={cn('flex items-center justify-center', focusRingClass)}
        style={{ width: numRegionWidth }}
        onKeyDown={(e) => {
          if (e.key !== ' ' && e.key !== 'Enter') return
          e.preventDefault()
          onCheckedChange()
        }}
      >
        <Checkbox
          size='sm'
          checked={checked}
          tabIndex={-1}
          aria-hidden
          className='pointer-events-none'
        />
      </div>
    </th>
  )
})

interface AddRowButtonProps {
  onClick: () => void
  /** A table lock blocks inserts: the button shows the lock and explains it. */
  blockedReason?: string
}

export const AddRowButton = React.memo(function AddRowButton({
  onClick,
  blockedReason,
}: AddRowButtonProps) {
  const Icon = blockedReason ? Lock : Plus
  return (
    <div className='px-0.5 py-1.25'>
      <Chip
        size='sm'
        leftIcon={Icon}
        disabled={Boolean(blockedReason)}
        disabledReason={blockedReason}
        onClick={onClick}
      >
        New row
      </Chip>
    </div>
  )
})
