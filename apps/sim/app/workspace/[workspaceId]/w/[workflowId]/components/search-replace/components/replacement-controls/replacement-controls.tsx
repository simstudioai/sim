'use client'

import { Chip, Combobox, Input } from '@sim/emcn'
import { countLabel } from '@/lib/core/utils/count-label'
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
  /** Why Replace can't run on the current match; unset when it can. */
  replaceActiveBlockedReason?: string
  /** Why Replace all can't run; unset when it can. */
  replaceAllBlockedReason?: string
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
  replaceActiveBlockedReason,
  replaceAllBlockedReason,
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
          {countLabel(eligibleCount, 'replaceable match', 'replaceable matches')}
        </span>
        <div className='flex shrink-0 gap-1.5 max-md:ml-auto'>
          <Chip
            size='md'
            className='max-md:pointer-coarse:min-h-11'
            disabled={disabled || isApplying || Boolean(replaceActiveBlockedReason)}
            disabledReason={disabled ? disabledReason : replaceActiveBlockedReason}
            onClick={onReplaceActive}
          >
            Replace
          </Chip>
          <Chip
            className='max-md:pointer-coarse:min-h-11'
            variant='primary'
            disabled={disabled || isApplying || Boolean(replaceAllBlockedReason)}
            disabledReason={disabled ? disabledReason : replaceAllBlockedReason}
            onClick={onReplaceAll}
          >
            {isApplying ? 'Replacing…' : 'Replace all'}
          </Chip>
        </div>
      </div>
    </div>
  )
}
