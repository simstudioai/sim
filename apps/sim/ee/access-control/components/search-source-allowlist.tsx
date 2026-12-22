'use client'

import { useId } from 'react'
import { Checkbox } from '@sim/emcn'
import { LIVE_SEARCH_SOURCE_TYPES } from '@/lib/knowledge/live/source-catalog'
import type { LiveSearchProviderId } from '@/lib/knowledge/search/live-provider-catalog'
import { allowlistDenies } from '@/lib/permission-groups/capabilities'
import { withSearchSourceAllowed } from '@/lib/permission-groups/search-sources'

interface SearchSourceAllowlistProps {
  value: LiveSearchProviderId[] | null
  onChange: (value: LiveSearchProviderId[] | null) => void
}

/** Edits `allowedSearchSources`: a checked source is open to everyone, any other needs a grant. */
export function SearchSourceAllowlist({ value, onChange }: SearchSourceAllowlistProps) {
  const idPrefix = useId()
  return (
    <div className='grid gap-0.5 sm:grid-cols-2'>
      {LIVE_SEARCH_SOURCE_TYPES.map(([type, { name }]) => {
        const id = `${idPrefix}-${type}`
        return (
          <label
            key={type}
            htmlFor={id}
            className='flex cursor-pointer items-center gap-2 rounded-md px-2 py-[5px] transition-colors hover-hover:bg-[var(--surface-active)]'
          >
            <Checkbox
              id={id}
              checked={!allowlistDenies(value, type)}
              onCheckedChange={(checked) =>
                onChange(withSearchSourceAllowed(value, type, checked === true))
              }
            />
            <span className='text-sm'>{name}</span>
          </label>
        )
      })}
    </div>
  )
}
