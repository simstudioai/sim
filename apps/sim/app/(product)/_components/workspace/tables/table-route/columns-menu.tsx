'use client'

import type { IconName } from '@sim/emcn/icon'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { columnTypeGlyph } from '@/app/(product)/_components/workspace/tables/column-types/column-types'
import { enrichmentMark } from '@/app/(product)/_components/workspace/tables/column-types/enrichment-marks'
import {
  type ColumnDefinition,
  getColumnId,
  type WorkflowGroup,
} from '@/app/(product)/_lib/data/tables'

interface ColumnsMenuProps {
  columns: ColumnDefinition[]
  workflowGroups: WorkflowGroup[]
  /** Column ids hidden from the grid. */
  hiddenColumns: string[]
  onChange: (hiddenColumns: string[]) => void
}

/**
 * A group's glyph as its header draws it: the workflow glyph, or the enrichment's mark, with the
 * enrichments glyph for a provider's brand, which a menu row cannot draw.
 */
function groupGlyph(group: WorkflowGroup | undefined): IconName {
  if (group?.type !== 'enrichment') return 'I118'
  const mark = enrichmentMark(group.enrichmentId)
  return typeof mark === 'string' ? mark : 'sparkles'
}

/**
 * Shows and hides grid columns, each row led by its column's glyph and checked while it shows. A workflow group's outputs follow its own toggle, which flips them
 * all at once; the group's spanning header is derived from the outputs still visible, so hiding them
 * all removes it. The menu stays open while columns are toggled.
 */
export function ColumnsMenu({
  columns,
  workflowGroups,
  hiddenColumns,
  onChange,
}: ColumnsMenuProps) {
  const hiddenCount = hiddenColumns.length

  const actions = (): MenuAction[] => {
    const hiddenSet = new Set(hiddenColumns)
    const plain: ColumnDefinition[] = []
    const byGroup = new Map<string, ColumnDefinition[]>()
    for (const col of columns) {
      if (!col.workflowGroupId) {
        plain.push(col)
        continue
      }
      const existing = byGroup.get(col.workflowGroupId)
      if (existing) existing.push(col)
      else byGroup.set(col.workflowGroupId, [col])
    }
    const groupById = new Map(workflowGroups.map((group) => [group.id, group]))

    /** Flips columns, refusing a change that would hide every column. */
    const toggle = (ids: string[], nextHidden: boolean) => {
      const next = new Set(hiddenColumns)
      for (const id of ids) {
        if (nextHidden) next.add(id)
        else next.delete(id)
      }
      if (next.size >= columns.length) return
      onChange([...next])
    }

    const rows: MenuAction[] = plain.map((col) => {
      const id = getColumnId(col)
      const visible = !hiddenSet.has(id)
      return {
        id,
        label: col.name,
        icon: columnTypeGlyph(col.type),
        checked: visible,
        onSelect: () => toggle([id], visible),
      }
    })
    for (const [groupId, children] of byGroup) {
      const childIds = children.map(getColumnId)
      const visibleCount = childIds.filter((id) => !hiddenSet.has(id)).length
      // The group reads visible only when every output is, so one click reveals the rest of a
      // partly hidden group rather than hiding what still shows.
      const allVisible = visibleCount === childIds.length
      rows.push({
        id: `group:${groupId}`,
        label: groupById.get(groupId)?.name ?? 'Workflow',
        icon: groupGlyph(groupById.get(groupId)),
        separatorBefore: rows.length > 0,
        checked: allVisible,
        onSelect: () => toggle(childIds, allVisible),
      })
      for (const col of children) {
        const id = getColumnId(col)
        const visible = !hiddenSet.has(id)
        rows.push({
          id,
          label: col.name,
          icon: columnTypeGlyph(col.type),
          checked: visible,
          onSelect: () => toggle([id], visible),
        })
      }
    }
    return rows
  }

  return (
    <Menu
      label='Columns'
      icon='columns'
      triggerSize='default'
      triggerText={hiddenCount > 0 ? `Columns · ${hiddenCount} hidden` : 'Columns'}
      disabled={columns.length === 0}
      actions={actions}
    />
  )
}
