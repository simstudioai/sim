'use client'

import { Chip, ChipDatePicker } from '@sim/emcn'
import { endsAtFromLastDay, lastDayFromEndsAt } from '@/ee/access-grants/lib/end-date'

interface EndDateFieldProps {
  /** When access ends, as the API stores it; null for no end. */
  value: string | null
  onChange: (endsAt: string | null) => void
  disabled?: boolean
}

/** Picks the last day of access, or none. */
export function EndDateField({ value, onChange, disabled }: EndDateFieldProps) {
  return (
    <div className='flex items-center gap-2'>
      <ChipDatePicker
        value={value ? lastDayFromEndsAt(value) : undefined}
        onChange={(day) => onChange(endsAtFromLastDay(day))}
        placeholder='No end date'
        align='start'
        disabled={disabled}
      />
      {value && (
        <Chip onClick={() => onChange(null)} disabled={disabled}>
          Clear
        </Chip>
      )}
    </div>
  )
}
