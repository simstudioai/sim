'use client'

import { Menu, type MenuAction } from '@sim/emcn/menu'
import { columnTypeOptionsForTable } from '@/app/(product)/_components/workspace/tables/column-types/column-types'
import { prefetchWorkflowPanel } from '@/app/(product)/_components/workspace/tables/workflow-panel/lazy'
import { type ColumnDefinition, LOCK_TOOLTIPS } from '@/app/(product)/_lib/data/tables'

interface ColumnDropdownProps {
  /** The control bar's is the page's create action; the one after the last header stays quiet. */
  placement: 'toolbar' | 'header'
  columns: readonly ColumnDefinition[]
  disabled?: boolean
  /** A schema lock disables the action and explains why on hover or focus. */
  blocked: boolean
  onPickType: (type: ColumnDefinition['type']) => void
  onPickWorkflow: () => void
  onPickEnrichment: () => void
}

/**
 * New column: the single entry point for creating a column, in the control bar and after the last
 * header. Lists every column type, then Workflow and Enrichments; picking one opens its panel.
 */
export function ColumnDropdown({
  placement,
  columns,
  disabled,
  blocked,
  onPickType,
  onPickWorkflow,
  onPickEnrichment,
}: ColumnDropdownProps) {
  const actions = (): MenuAction[] => [
    ...columnTypeOptionsForTable(columns, undefined).map((option) => ({
      id: option.type,
      label: option.label,
      icon: option.icon,
      disabled: Boolean(option.disabledReason),
      disabledReason: option.disabledReason,
      onSelect:
        option.type === 'workflow'
          ? onPickWorkflow
          : () => onPickType(option.type as ColumnDefinition['type']),
    })),
    { id: 'enrichments', label: 'Enrichments', icon: 'sparkles', onSelect: onPickEnrichment },
  ]
  return (
    <Menu
      label='New column'
      triggerSize='sm'
      triggerVariant={placement === 'toolbar' ? 'outline' : 'default'}
      disabled={disabled || blocked}
      disabledReason={blocked ? LOCK_TOOLTIPS.schema : undefined}
      actions={actions}
      onOpenChange={(open) => {
        if (open) prefetchWorkflowPanel()
      }}
    />
  )
}
