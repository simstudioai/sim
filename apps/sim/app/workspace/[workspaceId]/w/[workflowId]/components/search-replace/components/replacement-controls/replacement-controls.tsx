'use client'

import { Button, Combobox, Input } from '@sim/emcn'
import type { WorkflowSearchReplacementOption } from '@/lib/workflows/search-replace/types'

interface ReplacementControlsProps {
  replacement: string
  compatibleResourceOptions: WorkflowSearchReplacementOption[]
  usesResourceReplacement: boolean
  eligibleCount: number
  disabled?: boolean
  /** Why the replace buttons are disabled, when a temporary state does it. */
  disabledReason?: string
  isApplying?: boolean
  canReplaceActive: boolean
  canReplaceAll: boolean
  onReplacementChange: (replacement: string) => void
  /** Hears what is typed in the resource picker, which file options are searched by. */
  onReplacementSearchChange: (query: string) => void
  onReplaceActive: () => void
  onReplaceAll: () => void
}

export function ReplacementControls({
  replacement,
  compatibleResourceOptions,
  usesResourceReplacement,
  eligibleCount,
  disabled,
  disabledReason,
  isApplying,
  canReplaceActive,
  canReplaceAll,
  onReplacementChange,
  onReplacementSearchChange,
  onReplaceActive,
  onReplaceAll,
}: ReplacementControlsProps) {
  return (
    <div className='space-y-2'>
      {usesResourceReplacement ? (
        <Combobox
          options={compatibleResourceOptions.map((option) => ({
            label: option.label,
            value: option.value,
          }))}
          value={replacement}
          onChange={onReplacementChange}
          placeholder='Select replacement'
          searchable
          onSearchChange={onReplacementSearchChange}
          searchPlaceholder='Search resources…'
          emptyMessage='No matching replacements'
          disabled={disabled || compatibleResourceOptions.length === 0}
        />
      ) : (
        <Input
          value={replacement}
          placeholder='Replace'
          disabled={disabled}
          onChange={(event) => onReplacementChange(event.target.value)}
        />
      )}

      <div className='flex items-center justify-between gap-2 max-md:flex-wrap'>
        <span className='text-caption text-[var(--text-muted)]'>
          {eligibleCount} replaceable match{eligibleCount === 1 ? '' : 'es'}
        </span>
        <div className='flex shrink-0 gap-1.5 max-md:ml-auto'>
          <Button
            className='max-md:pointer-coarse:min-h-11'
            variant='default'
            disabled={disabled || isApplying || !canReplaceActive}
            disabledReason={disabled ? disabledReason : undefined}
            onClick={onReplaceActive}
          >
            Replace
          </Button>
          <Button
            className='max-md:pointer-coarse:min-h-11'
            variant='active'
            disabled={disabled || isApplying || !canReplaceAll}
            disabledReason={disabled ? disabledReason : undefined}
            onClick={onReplaceAll}
          >
            {isApplying ? 'Replacing…' : 'Replace all'}
          </Button>
        </div>
      </div>
    </div>
  )
}
