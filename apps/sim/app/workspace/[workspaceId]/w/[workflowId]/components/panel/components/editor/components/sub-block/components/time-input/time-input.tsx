'use client'

import { ChipTimePicker } from '@sim/emcn'
import { formatTimeInputDisplayLabel } from '@/lib/workflows/search-replace/indexer'
import { formatDisplayText } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/formatted-text'
import { getWorkflowSearchLabelHighlight } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/workflow-search-highlight'
import { useSubBlockValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-value'
import { useActiveSearchTarget } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/providers/active-search-target-provider'

interface TimeInputProps {
  blockId: string
  subBlockId: string
  placeholder?: string
  isPreview?: boolean
  previewValue?: string | null
  className?: string
  disabled?: boolean
}

/**
 * Time input wrapper for sub-block editor.
 * Connects the emcn `ChipTimePicker` to the sub-block store.
 */
export function TimeInput({
  blockId,
  subBlockId,
  placeholder,
  isPreview = false,
  previewValue,
  className,
  disabled = false,
}: TimeInputProps) {
  const activeSearchTarget = useActiveSearchTarget()
  const [storeValue, setStoreValue] = useSubBlockValue<string>(blockId, subBlockId)

  const value = isPreview ? previewValue : storeValue
  const displayLabel = value ? formatTimeInputDisplayLabel(value) : ''
  const workflowSearchHighlight = getWorkflowSearchLabelHighlight({
    activeSearchTarget,
    blockId,
    subBlockId,
    valuePath: [],
    label: displayLabel,
  })

  const handleChange = (newValue: string) => {
    if (isPreview || disabled) return
    setStoreValue(newValue)
  }

  return (
    <ChipTimePicker
      value={value || undefined}
      onChange={handleChange}
      placeholder={placeholder}
      disabled={isPreview || disabled}
      fullWidth
      className={className}
      displayValue={
        workflowSearchHighlight
          ? formatDisplayText(displayLabel, { workflowSearchHighlight })
          : undefined
      }
    />
  )
}
