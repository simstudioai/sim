'use client'

import { Chip, ChipDatePicker } from '@sim/emcn'
import { endsAtFromLastDay, lastDayFromEndsAt, todayUtc } from '@/ee/access-grants/lib/end-date'

interface EndDateFieldProps {
  /** When access ends, as the API stores it; null for no end. */
  value: string | null
  onChange: (endsAt: string | null) => void
}

/** Picks the last day of access, a whole day in UTC, or none. */
export function EndDateField({ value, onChange }: EndDateFieldProps) {
  return (
    <div className='flex items-center gap-2'>
      <ChipDatePicker
        value={value ? lastDayFromEndsAt(value) : undefined}
        onChange={(day) => onChange(endsAtFromLastDay(day))}
        today={todayUtc()}
        placeholder='No end date'
        align='start'
      />
      {value && (
        <>
          <span className='text-caption text-[var(--text-muted)]'>UTC</span>
          <Chip onClick={() => onChange(null)}>Clear</Chip>
        </>
      )}
    </div>
  )
}
