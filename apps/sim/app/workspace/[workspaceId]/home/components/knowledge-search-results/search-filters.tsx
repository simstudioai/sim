import { ChipDatePicker, ChipDropdown } from '@sim/emcn'
import { useQueryStates } from 'nuqs'
import { searchResultSourceName } from '@/lib/knowledge/connectors/search-connectors'
import {
  resourceUrlKeys,
  searchFilterParsers,
  UPDATED_WINDOWS,
} from '@/app/workspace/[workspaceId]/home/search-params'

interface SearchFiltersProps {
  /** Each source Search covers, with the name of one the organization added itself. */
  sources: ReadonlyMap<string, string | undefined>
}

/** Shared refinements for indexed and live search, backed by the same URL parameters. */
export function SearchFilters({ sources }: SearchFiltersProps) {
  const [filters, setFilters] = useQueryStates(searchFilterParsers, resourceUrlKeys)
  const labelFor = (type: string) =>
    type === 'upload' ? 'Uploads' : searchResultSourceName(type, sources.get(type))
  return (
    <div
      role='group'
      aria-label='Search filters'
      className='flex flex-wrap items-center gap-2 px-2 py-2'
    >
      <ChipDropdown
        variant='ghost'
        shape='round'
        aria-label={`Filter by source: ${filters.source ? labelFor(filters.source) : 'All sources'}`}
        matchTriggerWidth={false}
        value={filters.source ?? ''}
        options={[
          { value: '', label: 'All sources' },
          ...[...sources.keys()].map((type) => ({ value: type, label: labelFor(type) })),
        ]}
        onChange={(source) => void setFilters({ source: source || null })}
      />
      <ChipDropdown
        variant='ghost'
        shape='round'
        aria-label={`Filter by date: ${UPDATED_WINDOWS.find((window) => window.id === filters.updated)?.label ?? 'Any time'}`}
        matchTriggerWidth={false}
        value={filters.updated}
        options={UPDATED_WINDOWS.map((window) => ({ value: window.id, label: window.label }))}
        onChange={(value) => {
          const window = UPDATED_WINDOWS.find((entry) => entry.id === value)
          if (window)
            void setFilters(
              window.id === 'custom'
                ? { updated: window.id }
                : { updated: window.id, from: null, to: null }
            )
        }}
      />
      {filters.updated === 'custom' && (
        <ChipDatePicker
          mode='range'
          variant='ghost'
          placeholder='Updated between'
          startDate={filters.from?.toISOString().slice(0, 10)}
          endDate={filters.to?.toISOString().slice(0, 10)}
          onRangeChange={(start, end) =>
            void setFilters({ from: new Date(start), to: new Date(end) })
          }
          onClear={() => void setFilters({ updated: 'any', from: null, to: null })}
        />
      )}
    </div>
  )
}
