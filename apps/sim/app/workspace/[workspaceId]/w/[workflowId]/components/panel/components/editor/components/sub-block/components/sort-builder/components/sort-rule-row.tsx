import {
  Badge,
  Button,
  CollapsibleCardBody,
  CollapsibleCardHeader,
  CollapsibleCardRoot,
  Combobox,
  type ComboboxOption,
  Label,
  Trash,
} from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import type { SortRule } from '@/lib/table/query-builder/constants'
import { formatDisplayText } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/formatted-text'
import { getWorkflowSearchLabelHighlight } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/workflow-search-highlight'
import { useCardRowEditing } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-card-row-editing'
import { useActiveSearchTarget } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/providers/active-search-target-provider'

interface SortRuleRowProps {
  rule: SortRule
  index: number
  columns: ComboboxOption[]
  directionOptions: ComboboxOption[]
  isReadOnly: boolean
  isPreview: boolean
  blockId: string
  subBlockId: string
  onAdd: () => void
  onRemove: (id: string) => void
  onUpdate: (id: string, field: keyof SortRule, value: string) => void
  onToggleCollapse: (id: string) => void
}

export function SortRuleRow({
  rule,
  index,
  columns,
  directionOptions,
  isReadOnly,
  isPreview,
  blockId,
  subBlockId,
  onAdd,
  onRemove,
  onUpdate,
  onToggleCollapse,
}: SortRuleRowProps) {
  const rowEditing = useCardRowEditing(isPreview, isReadOnly)
  const activeSearchTarget = useActiveSearchTarget()
  const getDirectionLabel = (value: string) => {
    const option = directionOptions.find((dir) => dir.value === value)
    return option?.label || value
  }

  const getColumnLabel = (value: string) => {
    const option = columns.find((col) => col.value === value)
    return option?.label || value
  }

  const getLabelHighlight = (field: 'column' | 'direction', label: string) =>
    getWorkflowSearchLabelHighlight({
      activeSearchTarget,
      blockId,
      subBlockId,
      valuePath: [index, field],
      label,
    })

  const renderHeader = () => (
    <CollapsibleCardHeader
      collapsed={rule.collapsed}
      aria-label={`Sort ${index + 1}`}
      onToggle={() => onToggleCollapse(rule.id)}
      actions={
        rowEditing.hidden ? undefined : (
          <>
            <Button
              variant='ghost'
              disabled={Boolean(rowEditing.blockedReason)}
              disabledReason={rowEditing.blockedReason}
              onClick={onAdd}
              className='h-auto p-0'
            >
              <Plus className='size-3.5' />
              <span className='sr-only'>Add sort</span>
            </Button>
            <Button
              variant='ghost'
              disabled={Boolean(rowEditing.blockedReason)}
              disabledReason={rowEditing.blockedReason}
              onClick={() => onRemove(rule.id)}
              className='h-auto p-0 text-[var(--text-error)] hover-hover:text-[var(--text-error)]'
            >
              <Trash className='size-3.5' />
              <span className='sr-only'>Delete sort</span>
            </Button>
          </>
        )
      }
    >
      <span className='block truncate text-sm text-[var(--text-muted)]'>
        {rule.collapsed && rule.column
          ? formatDisplayText(getColumnLabel(rule.column), {
              workflowSearchHighlight: getLabelHighlight('column', getColumnLabel(rule.column)),
            })
          : `Sort ${index + 1}`}
      </span>
      {rule.collapsed && rule.column && (
        <Badge>
          {formatDisplayText(getDirectionLabel(rule.direction), {
            workflowSearchHighlight: getLabelHighlight(
              'direction',
              getDirectionLabel(rule.direction)
            ),
          })}
        </Badge>
      )}
    </CollapsibleCardHeader>
  )

  const renderContent = () => (
    <CollapsibleCardBody>
      <div className='flex flex-col gap-1.5'>
        <Label className='text-control'>Column</Label>
        <Combobox
          options={columns}
          value={rule.column}
          onChange={(v) => onUpdate(rule.id, 'column', v)}
          disabled={isReadOnly}
          placeholder='Select column'
          overlayContent={
            getLabelHighlight('column', getColumnLabel(rule.column)) ? (
              <span className='truncate text-[var(--text-primary)]'>
                {formatDisplayText(getColumnLabel(rule.column), {
                  workflowSearchHighlight: getLabelHighlight('column', getColumnLabel(rule.column)),
                })}
              </span>
            ) : undefined
          }
        />
      </div>

      <div className='flex flex-col gap-1.5'>
        <Label className='text-control'>Direction</Label>
        <Combobox
          options={directionOptions}
          value={rule.direction}
          onChange={(v) => onUpdate(rule.id, 'direction', v as 'asc' | 'desc')}
          disabled={isReadOnly}
          placeholder='Select direction'
          overlayContent={
            getLabelHighlight('direction', getDirectionLabel(rule.direction)) ? (
              <span className='truncate text-[var(--text-primary)]'>
                {formatDisplayText(getDirectionLabel(rule.direction), {
                  workflowSearchHighlight: getLabelHighlight(
                    'direction',
                    getDirectionLabel(rule.direction)
                  ),
                })}
              </span>
            ) : undefined
          }
        />
      </div>
    </CollapsibleCardBody>
  )

  return (
    <CollapsibleCardRoot data-sort-id={rule.id} collapsed={rule.collapsed}>
      {renderHeader()}
      {!rule.collapsed && renderContent()}
    </CollapsibleCardRoot>
  )
}
