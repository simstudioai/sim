import { ChipDropdown } from '@sim/emcn'
import { useQueryStates } from 'nuqs'
import { connectorDisplayName } from '@/lib/knowledge/connectors/search-connectors'
import { DateRangeFilter } from '@/app/workspace/[workspaceId]/components/date-range-filter'
import {
  resourceUrlKeys,
  searchFilterParsers,
  UPDATED_WINDOWS,
} from '@/app/workspace/[workspaceId]/home/search-params'

interface SearchFiltersProps {
  sourceTypes: readonly string[]
}

/** Shared refinements for indexed and live search, backed by the same URL parameters. */
export function SearchFilters({ sourceTypes }: SearchFiltersProps) {
  const [filters, setFilters] = useQueryStates(searchFilterParsers, resourceUrlKeys)
  return (
    <div
      role='group'
      aria-label='Search filters'
      className='flex flex-wrap items-center gap-2 py-2'
    >
      <ChipDropdown
        variant='ghost'
        edge='start'
        aria-label={`Filter by source: ${filters.source ? (filters.source === 'upload' ? 'Uploads' : connectorDisplayName(filters.source)) : 'All sources'}`}
        matchTriggerWidth={false}
        value={filters.source ?? ''}
        options={[
          { value: '', label: 'All sources' },
          ...sourceTypes.map((type) => ({
            value: type,
            label: type === 'upload' ? 'Uploads' : connectorDisplayName(type),
          })),
        ]}
        onChange={(source) => void setFilters({ source: source || null })}
      />
      <DateRangeFilter
        variant='ghost'
        options={UPDATED_WINDOWS.map((window) => ({ value: window.id, label: window.label }))}
        customValue='custom'
        value={filters.updated}
        startDate={filters.from?.toISOString().slice(0, 10)}
        endDate={filters.to?.toISOString().slice(0, 10)}
        onPresetChange={(value) => {
          const window = UPDATED_WINDOWS.find((entry) => entry.id === value)
          if (window) void setFilters({ updated: window.id, from: null, to: null })
        }}
        onRangeChange={(start, end) =>
          void setFilters({ updated: 'custom', from: new Date(start), to: new Date(end) })
        }
      />
    </div>
  )
}
