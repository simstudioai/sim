'use client'

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  focusRingClass,
  Tooltip,
} from '@sim/emcn'
import { Lock, Plus, Sparkles } from '@sim/emcn/icons'
import type { ColumnDefinition } from '@/lib/table'
import {
  type ColumnTypeOption,
  columnTypeOptionsForTable,
} from '@/app/workspace/[workspaceId]/tables/[tableId]/components/column-config-sidebar'
import { prefetchWorkflowSidebarBody } from '@/app/workspace/[workspaceId]/tables/[tableId]/components/workflow-sidebar'
import { LOCK_TOOLTIPS } from '@/app/workspace/[workspaceId]/tables/[tableId]/lock-copy'

const CELL_HEADER =
  'border-[var(--border)] border-r border-b bg-[var(--bg)] px-2 py-[7px] text-left align-middle'

interface ColumnDropdownProps {
  columns: readonly ColumnDefinition[]
  disabled: boolean
  onPickType: (type: ColumnDefinition['type']) => void
  onPickWorkflow: () => void
  onPickEnrichment: () => void
  /** A schema lock disables the action and explains why on hover or focus. */
  blocked: boolean
  /** Editing is paused (the connection is down): the action stays, disabled with it. */
  pausedReason?: string
}

interface ColumnTypeMenuItemProps {
  option: ColumnTypeOption
  onSelect: () => void
  /** Runs when the item is highlighted by pointer or keyboard, before it is picked. */
  onHighlight?: () => void
}

function ColumnTypeMenuItem({ option, onSelect, onHighlight }: ColumnTypeMenuItemProps) {
  const Icon = option.icon
  const item = (
    <DropdownMenuItem
      aria-disabled={option.disabledReason ? true : undefined}
      className={cn(option.disabledReason && 'cursor-not-allowed opacity-40 focus:bg-transparent')}
      onFocus={option.disabledReason ? undefined : onHighlight}
      onSelect={(event) => {
        if (option.disabledReason) {
          event.preventDefault()
          return
        }
        onSelect()
      }}
    >
      <Icon className='size-3.5 text-[var(--text-icon)]' />
      {option.label}
    </DropdownMenuItem>
  )

  if (!option.disabledReason) return item

  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{item}</Tooltip.Trigger>
      <Tooltip.Content>{option.disabledReason}</Tooltip.Content>
    </Tooltip.Root>
  )
}

/**
 * "+ New column", the table's last header cell and the single entry point for creating a column.
 * Lists every column type plus "Workflow" and "Enrichments"; picking a type opens the right
 * sidebar pre-seeded. It renders a `<th>`, as it lives inside the header `<tr>`.
 */
export function ColumnDropdown({
  columns,
  disabled,
  onPickType,
  onPickWorkflow,
  onPickEnrichment,
  blocked,
  pausedReason,
}: ColumnDropdownProps) {
  const Icon = blocked ? Lock : Plus
  const blockedReason = blocked ? LOCK_TOOLTIPS.schema : pausedReason
  const triggerButton = (
    <button
      type='button'
      className={cn(
        'flex h-5 items-center gap-2',
        focusRingClass,
        blockedReason ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'
      )}
      disabled={disabled}
      aria-disabled={blockedReason ? true : undefined}
    >
      <Icon className='size-3.5 shrink-0 text-[var(--text-icon)]' />
      <span className='text-control text-[var(--text-primary)]'>New column</span>
    </button>
  )

  if (blockedReason) {
    return (
      <th className={CELL_HEADER}>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>{triggerButton}</Tooltip.Trigger>
          <Tooltip.Content>{blockedReason}</Tooltip.Content>
        </Tooltip.Root>
      </th>
    )
  }

  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{triggerButton}</DropdownMenuTrigger>
      <DropdownMenuContent align='start' side='bottom' sideOffset={4}>
        {columnTypeOptionsForTable(columns, undefined).map((option) => {
          const onSelect =
            option.type === 'workflow'
              ? onPickWorkflow
              : () => onPickType(option.type as ColumnDefinition['type'])
          return (
            <ColumnTypeMenuItem
              key={option.type}
              option={option}
              onSelect={onSelect}
              onHighlight={option.type === 'workflow' ? prefetchWorkflowSidebarBody : undefined}
            />
          )
        })}
        <DropdownMenuItem onSelect={onPickEnrichment}>
          <Sparkles className='size-3.5 text-[var(--text-icon)]' />
          Enrichments
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  return <th className={CELL_HEADER}>{menu}</th>
}
