'use client'

import { ActivityRow, Badge, Chip, ChipDropdown, Switch, toast } from '@sim/emcn'
import { formatDate } from '@sim/utils/formatting'
import { useQueryStates } from 'nuqs'
import { AccessRequestReview } from '@/components/access-requests/access-request-review'
import {
  accessRequestUrlOptions,
  accessReviewSearchParams,
} from '@/components/access-requests/search-params'
import { ACCESS_REQUEST_STATUS_LABELS } from '@/components/access-requests/status'
import type { SettingsAction } from '@/components/settings/settings-header'
import { ACCESS_REQUEST_MAX_SEARCH_LENGTH } from '@/lib/access-requests/constants'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  ACCESS_REQUEST_PAGE_SIZE,
  useAccessRequestSettings,
  useOrganizationAccessRequests,
  useUpdateAccessRequestSettings,
} from '@/hooks/queries/access-requests'
import { useDebounce } from '@/hooks/use-debounce'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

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

  const content = (
    <div className='flex flex-col gap-6'>
      {settings.isPending ? null : (
        <SettingsSection label='Settings'>
          {settings.isError ? (
            <SettingsQueryErrorState
              variant='inline'
              error={settings.error}
              fallback='Failed to load request settings'
              isRetrying={settings.isFetching}
              onRetry={() => void settings.refetch()}
            />
          ) : (
            <SettingsRow
              label='Allow requests'
              htmlFor='allow-access-requests'
              description={
                settings.data.allowRequests === false
                  ? 'New requests and approvals are paused. You can still decline pending requests.'
                  : undefined
              }
            >
              <Switch
                id='allow-access-requests'
                checked={settings.data.allowRequests}
                onCheckedChange={(checked) =>
                  updateSettings.mutate(checked, {
                    onError: (error) => toast.error(error.message),
                  })
                }
                disabled={updateSettings.isPending}
              />
            </SettingsRow>
          )}
        </SettingsSection>
      )}
      <div className='flex flex-col gap-4'>
        <SettingsList
          title={requestLabel}
          empty={
            searchPending || requests.isPending
              ? null
              : debouncedSearch
                ? 'No requests found'
                : status === 'pending'
                  ? 'No pending requests'
                  : status === 'all'
                    ? 'No requests yet'
                    : `No ${ACCESS_REQUEST_STATUS_LABELS[status].toLowerCase()} requests`
          }
          status={
            requests.isError && !searchPending ? (
              <SettingsQueryErrorState
                variant='inline'
                error={requests.error}
                fallback='Failed to load requests'
                isRetrying={requests.isFetching}
                onRetry={() => void requests.refetch()}
              />
            ) : undefined
          }
          actions={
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
              variant='ghost'
            />
          }
        >
          {!searchPending &&
            requests.data?.requests.map((request) => (
              <ActivityRow
                key={request.id}
                density='comfortable'
                title={request.targetLabel}
                detail={`${request.filedBy ? `Filed by ${request.filedBy.name} for ` : ''}${request.requester.name || request.requester.email} · ${formatDate(new Date(request.createdAt))}`}
                textMetadata={<Badge>{ACCESS_REQUEST_STATUS_LABELS[request.status]}</Badge>}
                onOpen={() => void setParams({ 'request-id': request.id }, { history: 'push' })}
              />
            ))}
        </SettingsList>
        {!searchPending && (page > 0 || requests.data?.hasMore) && (
          <div className='flex items-center justify-between'>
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
      </div>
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
    placeholder: 'Search requests…',
    maxLength: ACCESS_REQUEST_MAX_SEARCH_LENGTH,
  }

  return (
    <SettingsPanel actions={actions} search={search}>
      {content}
    </SettingsPanel>
  )
}
