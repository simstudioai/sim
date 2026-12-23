'use client'

import type React from 'react'
import { memo, useMemo, useState } from 'react'
import {
  Chip,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemLabel,
  DropdownMenuTrigger,
} from '@sim/emcn'
import { Check, Columns3, Workflow } from '@sim/emcn/icons'
import type { ColumnDefinition, WorkflowGroup } from '@/lib/table'
import { getColumnId } from '@/lib/table/column-keys'
import { columnTypeById } from '@/lib/table/column-types'
import { getEnrichment } from '@/enrichments/registry'

interface ColumnsMenuProps {
  columns: ColumnDefinition[]
  workflowGroups: WorkflowGroup[]
  /** **Column ids** currently hidden from the grid. */
  hiddenColumns: string[]
  onChange: (hiddenColumns: string[]) => void
}

type IconComponent = React.ComponentType<{ className?: string }>

/** A group's mark as its header draws it: the enrichment's icon, else the workflow mark. */
function groupIcon(group: WorkflowGroup | undefined): IconComponent {
  const enrichment = group?.type === 'enrichment' ? getEnrichment(group.enrichmentId) : undefined
  return enrichment?.icon ?? Workflow
}

/**
 * Show/hide picker for grid columns, each row led by its column's type mark and checked
 * while it shows. Workflow output columns nest under their group with a parent toggle
 * that flips all of its children at once — the group's spanning header is derived from
 * whichever children stay visible, so hiding them all removes the header too.
 */
export const ColumnsMenu = memo(function ColumnsMenu({
  columns,
  workflowGroups,
  hiddenColumns,
  onChange,
}: ColumnsMenuProps) {
  const [open, setOpen] = useState(false)
  const hiddenSet = new Set(hiddenColumns)

  const { plain, groups } = useMemo(() => {
    const plainColumns: ColumnDefinition[] = []
    const byGroup = new Map<string, ColumnDefinition[]>()
    for (const col of columns) {
      if (col.workflowGroupId) {
        const existing = byGroup.get(col.workflowGroupId)
        if (existing) existing.push(col)
        else byGroup.set(col.workflowGroupId, [col])
      } else {
        plainColumns.push(col)
      }
    }
    const groupById = new Map(workflowGroups.map((group) => [group.id, group]))
    return {
      plain: plainColumns,
      groups: [...byGroup.entries()].map(([groupId, children]) => {
        const group = groupById.get(groupId)
        return {
          groupId,
          name: group?.name ?? 'Workflow',
          icon: groupIcon(group),
          children,
        }
      }),
    }
  }, [columns, workflowGroups])

  /**
   * Flips one or more columns. Rejects a change that would hide every column —
   * an empty grid has nothing left to act on.
   */
  const toggle = (ids: string[], nextHidden: boolean) => {
    const next = new Set(hiddenColumns)
    for (const id of ids) {
      if (nextHidden) next.add(id)
      else next.delete(id)
    }
    if (next.size >= columns.length) return
    onChange([...next])
  }

  const hiddenCount = hiddenColumns.length

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        {/* `active` alone signals that something is hidden — the label stays fixed
            so the bar doesn't reflow as columns are toggled. */}
        <Chip active={hiddenCount > 0} leftIcon={Columns3} mobileIconOnly>
          Columns
        </Chip>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align='end'
        className='max-h-[var(--radix-dropdown-menu-content-available-height,400px)]'
      >
        <div className='flex flex-col gap-0.5'>
          {plain.map((col) => {
            const id = getColumnId(col)
            return (
              <ColumnToggleRow
                key={id}
                icon={columnTypeById(col.type).icon}
                label={col.name}
                visible={!hiddenSet.has(id)}
                onToggle={(nextVisible) => toggle([id], !nextVisible)}
              />
            )
          })}
          {groups.map((group) => {
            const childIds = group.children.map(getColumnId)
            const visibleCount = childIds.filter((id) => !hiddenSet.has(id)).length
            return (
              <div key={group.groupId} className='flex flex-col gap-0.5'>
                {/* `visible` is all-children-visible, so a partial group reads as
                    not-yet-visible and one click reveals the rest rather than
                    hiding what is still showing. */}
                <ColumnToggleRow
                  icon={group.icon}
                  label={group.name}
                  visible={visibleCount === childIds.length}
                  partial={visibleCount > 0 && visibleCount < childIds.length}
                  onToggle={(nextVisible) => toggle(childIds, !nextVisible)}
                />
                {group.children.map((col) => {
                  const id = getColumnId(col)
                  return (
                    <ColumnToggleRow
                      key={id}
                      icon={columnTypeById(col.type).icon}
                      label={col.name}
                      visible={!hiddenSet.has(id)}
                      indented
                      onToggle={(nextVisible) => toggle([id], !nextVisible)}
                    />
                  )
                })}
              </div>
            )
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
})

interface ColumnToggleRowProps {
  icon: IconComponent
  label: string
  visible: boolean
  /** Group parent whose children are only partly visible. */
  partial?: boolean
  indented?: boolean
  onToggle: (nextVisible: boolean) => void
}

function ColumnToggleRow({
  icon: Icon,
  label,
  visible,
  partial,
  indented,
  onToggle,
}: ColumnToggleRowProps) {
  return (
    <DropdownMenuItem
      role='menuitemcheckbox'
      aria-checked={partial ? 'mixed' : visible}
      onSelect={(event) => {
        event.preventDefault()
        onToggle(!visible)
      }}
      className={cn(indented && 'pl-8')}
    >
      <Icon className='size-4 shrink-0 text-[var(--text-icon)]' />
      <DropdownMenuItemLabel label={label} className='text-left' />
      {(visible || partial) && <Check className={cn('ml-auto!', partial && 'opacity-60')} />}
    </DropdownMenuItem>
  )
}
