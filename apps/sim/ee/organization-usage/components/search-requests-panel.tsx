'use client'

import {
  activityListClass,
  ChipDropdown,
  EmptyLine,
  OverflowText,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@sim/emcn'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { SearchRequestGrouping } from '@/lib/billing/search-requests/types'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useUsageWindow } from '@/ee/organization-usage/hooks/use-usage-window'
import { useOrganizationSearchRequests } from '@/hooks/queries/organization-usage'

const GROUPINGS: { value: SearchRequestGrouping; label: string }[] = [
  { value: 'member', label: 'Members' },
  { value: 'type', label: 'Request types' },
  { value: 'surface', label: 'Where it was used' },
  { value: 'outcome', label: 'Outcomes' },
]

/** Names for the stored values of the groupings that are not people. */
const VALUE_LABELS: Record<string, string> = {
  search: 'Search',
  answer: 'Assistant answer',
  read_document: 'Document read',
  search_people: 'People search',
  search_experts: 'Expert search',
  list_activity: 'Activity list',
  list_chat_history: 'Chat history list',
  sim_link: 'Sim Link',
  web: 'Web',
  desktop: 'Desktop',
  slack: 'Slack',
  mcp: 'MCP',
  api: 'API',
  workflow: 'Workflows',
  pending: 'In progress',
  success: 'Succeeded',
  error: 'Failed',
  cancelled: 'Canceled',
  rate_limited: 'Rate limited',
  refused: 'Refused',
}

interface SearchRequestsPanelProps {
  organizationId: string
}

/** How many Search requests an organization made, and how many succeeded. */
export function SearchRequestsPanel({ organizationId }: SearchRequestsPanelProps) {
  const { window, searchGroup, setState } = useUsageWindow()
  const requests = useOrganizationSearchRequests(organizationId, window, searchGroup)
  const { error, isError, isFetching, refetch } = requests
  const data = isBlockingQueryError(requests) ? undefined : requests.data

  return (
    <SettingsSection label='Search requests'>
      <div className='flex flex-col gap-3'>
        <ChipDropdown
          matchTriggerWidth={false}
          className='max-w-full self-start'
          options={GROUPINGS}
          value={searchGroup}
          onChange={(value) => void setState({ searchGroup: value })}
          aria-label='Group search requests by'
        />
        {isError && (
          <SettingsQueryErrorState
            error={error}
            fallback="Couldn't load Search requests"
            isRetrying={isFetching}
            onRetry={() => void refetch()}
          />
        )}
        {!data ? null : data.rows.length === 0 ? (
          <EmptyLine>No Search requests in this period</EmptyLine>
        ) : (
          <div className={activityListClass}>
            <Table variant='list'>
              <TableHeader>
                <TableRow>
                  <TableHead scope='col'>
                    {GROUPINGS.find(({ value }) => value === searchGroup)?.label}
                  </TableHead>
                  <TableHead scope='col' className='text-right'>
                    Requests
                  </TableHead>
                  <TableHead scope='col' className='text-right'>
                    Succeeded
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((row) => (
                  <TableRow key={row.id ?? 'unidentified'}>
                    <TableCell className='max-w-65'>
                      <OverflowText
                        label={
                          searchGroup === 'member'
                            ? row.label
                            : (VALUE_LABELS[row.label] ?? row.label)
                        }
                        className='text-sm'
                      />
                    </TableCell>
                    <TableCell className='text-right tabular-nums'>
                      {row.requests.toLocaleString('en-US')}
                    </TableCell>
                    <TableCell className='text-right tabular-nums'>
                      {row.succeeded.toLocaleString('en-US')}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {data?.truncated && (
          <span className='text-caption text-[var(--text-muted)]'>
            Showing the 100 largest groups
          </span>
        )}
      </div>
    </SettingsSection>
  )
}
