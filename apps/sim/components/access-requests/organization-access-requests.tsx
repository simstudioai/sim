'use client'

import { Chip, ChipDropdown, ChipSwitch, ChipTag, toast } from '@sim/emcn'
import { useQueryStates } from 'nuqs'
import { AccessRequestReview } from '@/components/access-requests/access-request-review'
import {
  accessRequestUrlOptions,
  accessReviewSearchParams,
} from '@/components/access-requests/search-params'
import { ACCESS_REQUEST_STATUS_LABELS } from '@/components/access-requests/status'
import type { SettingsAction } from '@/components/settings/settings-header'
import { ACCESS_REQUEST_MAX_SEARCH_LENGTH } from '@/lib/access-requests/constants'
import type { AccessRequestRecord } from '@/lib/api/contracts/access-requests'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  ACCESS_REQUEST_PAGE_SIZE,
  useAccessRequestSettings,
  useOrganizationAccessRequests,
  useUpdateAccessRequestSettings,
} from '@/hooks/queries/access-requests'
import { useDebounce } from '@/hooks/use-debounce'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

/** Who asked: the first person, and how many asked for the same workspace after them. */
function requestersLabel({ requester, requesters }: AccessRequestRecord): string {
  const others = requesters.length - 1
  const first = requester.name || requester.email
  return others > 0 ? `${first} and ${others} ${others === 1 ? 'other' : 'others'}` : first
}

interface OrganizationAccessRequestsProps {
  organizationId: string
  actions?: SettingsAction[]
}

export function OrganizationAccessRequests({
  organizationId,
  actions,
}: OrganizationAccessRequestsProps) {
  const [params, setParams] = useQueryStates(accessReviewSearchParams, {
    ...accessRequestUrlOptions,
  })
  const searchTerm = params['request-search']
  const setSearchTerm = useDebouncedSearchSetter((value, options) =>
    setParams({ 'request-search': value, 'request-page': 0 }, options)
  )
  const debouncedSearch = useDebounce(searchTerm.trim(), SEARCH_DEBOUNCE_MS)
  const searchPending = searchTerm.trim() !== debouncedSearch
  const page = params['request-page']
  const requests = useOrganizationAccessRequests(
    organizationId,
    page * ACCESS_REQUEST_PAGE_SIZE,
    params['request-status'],
    debouncedSearch
  )
  const settings = useAccessRequestSettings(organizationId)
  const updateSettings = useUpdateAccessRequestSettings(organizationId)
  const status = params['request-status']
  const requestLabel =
    status === 'all' ? 'Requests' : `${ACCESS_REQUEST_STATUS_LABELS[status]} requests`
  const requestCount = !searchPending && !requests.isError ? requests.data?.total : undefined

  const content = (
    <div className='flex flex-col gap-7'>
      {settings.isPending ? (
        <SettingsEmptyState variant='inline'>Loading request settings...</SettingsEmptyState>
      ) : settings.isError ? (
        <SettingsQueryErrorState
          variant='inline'
          error={settings.error}
          fallback='Failed to load request settings'
          isRetrying={settings.isFetching}
          onRetry={() => void settings.refetch()}
        />
      ) : (
        <SettingsResourceRow
          title='Allow requests'
          description={
            settings.data.allowRequests === false
              ? 'New requests and approvals are paused. You can still decline pending requests.'
              : undefined
          }
          trailing={
            <ChipSwitch
              aria-label='Allow requests'
              size='compact'
              options={[
                { value: 'enabled', label: 'Enabled' },
                { value: 'paused', label: 'Paused' },
              ]}
              value={settings.data.allowRequests ? 'enabled' : 'paused'}
              onChange={(value) =>
                updateSettings.mutate(value === 'enabled', {
                  onError: (error) => toast.error(error.message),
                })
              }
              disabled={updateSettings.isPending}
            />
          }
        />
      )}
      <SettingsSection
        label={requestCount === undefined ? requestLabel : `${requestLabel} (${requestCount})`}
        action={
          <ChipDropdown
            value={params['request-status']}
            onChange={(value) =>
              void setParams({
                'request-status': value as (typeof params)['request-status'],
                'request-page': 0,
              })
            }
            options={[
              { value: 'pending', label: 'Pending' },
              { value: 'fulfilled', label: ACCESS_REQUEST_STATUS_LABELS.fulfilled },
              { value: 'declined', label: 'Declined' },
              { value: 'cancelled', label: 'Cancelled' },
              { value: 'closed', label: 'Closed' },
              { value: 'all', label: 'All requests' },
            ]}
            aria-label='Filter request status'
          />
        }
      >
        {searchPending || requests.isPending ? (
          <SettingsEmptyState variant='inline'>
            <span role='status'>Loading requests...</span>
          </SettingsEmptyState>
        ) : requests.isError ? (
          <SettingsQueryErrorState
            variant='inline'
            error={requests.error}
            fallback='Failed to load requests'
            isRetrying={requests.isFetching}
            onRetry={() => void requests.refetch()}
          />
        ) : (
          <div className={RESOURCE_LIST_STACK}>
            {requests.data.requests.length === 0 && (
              <SettingsEmptyState variant='inline'>
                {debouncedSearch
                  ? 'No requests found'
                  : status === 'pending'
                    ? 'No pending requests'
                    : status === 'all'
                      ? 'No requests yet'
                      : `No ${ACCESS_REQUEST_STATUS_LABELS[status].toLowerCase()} requests`}
              </SettingsEmptyState>
            )}
            {requests.data.requests.map((request) => (
              <SettingsResourceRow
                key={request.id}
                title={request.targetLabel}
                description={`${request.filedBy && request.requesters.length === 1 ? `Filed by ${request.filedBy.name} for ` : ''}${requestersLabel(request)} · ${new Date(request.createdAt).toLocaleDateString()}`}
                badge={
                  <ChipTag variant='gray'>{ACCESS_REQUEST_STATUS_LABELS[request.status]}</ChipTag>
                }
                onClick={() => void setParams({ 'request-id': request.id }, { history: 'push' })}
                clickLabel={`Review ${request.targetLabel} request from ${requestersLabel(request)}`}
              />
            ))}
          </div>
        )}
        {!searchPending && (page > 0 || requests.data?.hasMore) && (
          <div className='mt-5 flex items-center justify-between'>
            <Chip
              disabled={page === 0 || requests.isFetching}
              onClick={() => void setParams({ 'request-page': page - 1 })}
            >
              Previous
            </Chip>
            <span className='text-sm text-[var(--text-muted)]'>Page {page + 1}</span>
            <Chip
              disabled={!requests.data?.hasMore || requests.isFetching}
              onClick={() => void setParams({ 'request-page': page + 1 })}
            >
              Next
            </Chip>
          </div>
        )}
      </SettingsSection>
      {params['request-id'] && (
        <AccessRequestReview
          key={params['request-id']}
          organizationId={organizationId}
          requestId={params['request-id']}
          onClose={() => void setParams({ 'request-id': null })}
        />
      )}
    </div>
  )

  const search = {
    value: searchTerm,
    onChange: setSearchTerm,
    placeholder: 'Search requests...',
    maxLength: ACCESS_REQUEST_MAX_SEARCH_LENGTH,
  }

  return (
    <SettingsPanel actions={actions} search={search}>
      {content}
    </SettingsPanel>
  )
}
