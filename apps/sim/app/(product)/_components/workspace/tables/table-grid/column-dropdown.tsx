'use client'

import { Icon } from '@sim/emcn/icon'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { columnTypeOptionsForTable } from '@/app/(product)/_components/workspace/tables/column-types/column-types'
import styles from '@/app/(product)/_components/workspace/tables/table-grid/table-grid.module.css'
import { prefetchWorkflowPanel } from '@/app/(product)/_components/workspace/tables/workflow-panel/lazy'
import { type ColumnDefinition, LOCK_TOOLTIPS } from '@/app/(product)/_lib/data/tables'

interface NewColumnActionsInput {
  columns: readonly ColumnDefinition[]
  /** Why no column can be added, such as a schema lock: every row stays disabled and says so. */
  blockedReason: string | undefined
  onPickType: (type: ColumnDefinition['type']) => void
  onPickWorkflow: () => void
  onPickEnrichment: () => void
}

/**
 * The New column menu, the single way to create a column: every column type, then Workflow and
 * Enrichments. Picking one opens its panel.
 */
export function newColumnActions({
  columns,
  blockedReason,
  onPickType,
  onPickWorkflow,
  onPickEnrichment,
}: NewColumnActionsInput): MenuAction[] {
  return [
    ...columnTypeOptionsForTable(columns, undefined).map((option) => {
      const reason = blockedReason ?? option.disabledReason
      return {
        id: option.type,
        label: option.label,
        icon: option.icon,
        disabled: Boolean(reason),
        disabledReason: reason,
        onSelect:
          option.type === 'workflow'
            ? onPickWorkflow
            : () => onPickType(option.type as ColumnDefinition['type']),
      }
    }),
    {
      id: 'enrichments',
      label: 'Enrichments',
      icon: 'sparkles',
      disabled: Boolean(blockedReason),
      disabledReason: blockedReason,
      onSelect: onPickEnrichment,
    },
  ]
}

interface NewColumnHeaderProps {
  /** While a column is being added. */
  disabled: boolean
  /** Opens the New column menu at the header's start edge, as a column's options menu opens. */
  onOpen: (x: number, y: number) => void
}

/**
 * New column as the header row's last cell, set as every column header is: a glyph and its label
 * in the header's type and padding.
 */
export function NewColumnHeader({ disabled, onOpen }: NewColumnHeaderProps) {
  return (
    <th className={styles.headerCell}>
      <div className={styles.headerRow}>
        <button
          type='button'
          className={styles.headerButton}
          aria-haspopup='menu'
          disabled={disabled}
          onClick={(e) => {
            const rect = e.currentTarget.closest('th')?.getBoundingClientRect()
            if (rect) onOpen(rect.left, rect.bottom)
          }}
          onPointerEnter={prefetchWorkflowPanel}
          onFocus={prefetchWorkflowPanel}
        >
          <Icon name='I074' />
          <span className={styles.headerLabel} data-type='T043'>
            New column
          </span>
        </button>
      </div>
    </th>
  )
}

interface ColumnDropdownProps {
  columns: readonly ColumnDefinition[]
  /** A schema lock disables the action and explains why on hover or focus. */
  blocked: boolean
  onPickType: (type: ColumnDefinition['type']) => void
  onPickWorkflow: () => void
  onPickEnrichment: () => void
}

/** New column in the control bar, the page's create action, opening the same menu as the header. */
export function ColumnDropdown({
  columns,
  blocked,
  onPickType,
  onPickWorkflow,
  onPickEnrichment,
}: ColumnDropdownProps) {
  return (
    <Menu
      label='New column'
      triggerSize='sm'
      triggerVariant='outline'
      disabled={blocked}
      disabledReason={blocked ? LOCK_TOOLTIPS.schema : undefined}
      actions={() =>
        newColumnActions({
          columns,
          blockedReason: undefined,
          onPickType,
          onPickWorkflow,
          onPickEnrichment,
        })
      }
      onOpenChange={(open) => {
        if (open) prefetchWorkflowPanel()
      }}
    />
  )
}
