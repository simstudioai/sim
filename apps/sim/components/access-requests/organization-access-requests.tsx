'use client'

import type { ReactNode } from 'react'
import { ActivityRow, Badge, ChipDropdown, EmptyLine, Switch, toast } from '@sim/emcn'
import { formatDate } from '@sim/utils/formatting'
import { useQueryStates } from 'nuqs'
import { AccessRequestReview } from '@/components/access-requests/access-request-review'
import {
  accessRequestUrlOptions,
  accessReviewSearchParams,
} from '@/components/access-requests/search-params'
import { ACCESS_REQUEST_STATUS_LABELS } from '@/components/access-requests/status'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { ACCESS_REQUEST_MAX_SEARCH_LENGTH } from '@/lib/access-requests/constants'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  useAccessRequestSettings,
  useOrganizationAccessRequestPages,
  useUpdateAccessRequestSettings,
} from '@/hooks/queries/access-requests'
import { useDebounce } from '@/hooks/use-debounce'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

interface OrganizationAccessRequestsProps {
  organizationId: string
  actions?: SettingsAction[]
  /** The page's view tabs, rendered as the body's first child. */
  tabs?: ReactNode
}

const STATUS_OPTIONS = [
  { value: 'pending', label: 'Pending' },
  { value: 'fulfilled', label: ACCESS_REQUEST_STATUS_LABELS.fulfilled },
  { value: 'declined', label: 'Declined' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All requests' },
]

export function OrganizationAccessRequests({
  organizationId,
  actions,
  tabs,
}: OrganizationAccessRequestsProps) {
  const [params, setParams] = useQueryStates(accessReviewSearchParams, {
    ...accessRequestUrlOptions,
  })
  const searchTerm = params['request-search']
  const setSearchTerm = useDebouncedSearchSetter((value, options) =>
    setParams({ 'request-search': value }, options)
  )
  const debouncedSearch = useDebounce(searchTerm.trim(), SEARCH_DEBOUNCE_MS)
  const searchPending = searchTerm.trim() !== debouncedSearch
  const status = params['request-status']
  const requests = useOrganizationAccessRequestPages(organizationId, status, debouncedSearch)
  const requestsBlocked = isBlockingQueryError(requests)
  const requestPages = requestsBlocked ? undefined : requests.data
  const requestsError = (
    <SettingsQueryErrorState
      error={requests.error}
      fallback="Couldn't load requests"
      isRetrying={requests.isFetching}
      onRetry={() => void requests.refetch()}
    />
  )
  const settings = useAccessRequestSettings(organizationId)
  const updateSettings = useUpdateAccessRequestSettings(organizationId)
  const requestLabel =
    status === 'all' ? 'Requests' : `${ACCESS_REQUEST_STATUS_LABELS[status]} requests`

  return (
    <SettingsPanel
      actions={actions}
      search={{
        value: searchTerm,
        onChange: setSearchTerm,
        placeholder: 'Search requests…',
        maxLength: ACCESS_REQUEST_MAX_SEARCH_LENGTH,
        trailing: (
          <ChipDropdown
            value={status}
            onChange={(value) =>
              void setParams({ 'request-status': value as (typeof params)['request-status'] })
            }
            options={STATUS_OPTIONS}
            aria-label='Filter request status'
            variant='ghost'
          />
        ),
      }}
    >
      {tabs}
      {/* The list waits for the policy read, so nothing moves when it lands. */}
      {settings.isPending ? null : (
        <>
          {!settings.data ? (
            <SettingsQueryErrorState
              error={settings.error}
              fallback="Couldn't load request settings"
              isRetrying={settings.isFetching}
              onRetry={() => void settings.refetch()}
            />
          ) : (
            <SettingsSection label='Policy'>
              <SettingsRow
                label='Allow requests'
                htmlFor='allow-access-requests'
                description={
                  settings.data.allowRequests === false
                    ? 'New requests and approvals are paused; pending requests can still be declined'
                    : undefined
                }
              >
                <Switch
                  id='allow-access-requests'
                  checked={settings.data.allowRequests}
                  onCheckedChange={(checked) =>
                    updateSettings.mutate(checked, {
                      onError: (error) =>
                        toast.error("Couldn't update request settings", {
                          description: getUserFacingErrorMessage(error, '') || undefined,
                        }),
                    })
                  }
                  disabled={updateSettings.isPending}
                />
              </SettingsRow>
            </SettingsSection>
          )}
          {debouncedSearch &&
          !searchPending &&
          requestPages?.pages.every((page) => page.requests.length === 0) &&
          !requests.hasNextPage ? (
            <EmptyLine>No matching requests</EmptyLine>
          ) : (
            <SettingsList
              title={requestLabel}
              empty={
                searchPending || requests.isPending
                  ? null
                  : status === 'pending'
                    ? 'No pending requests'
                    : status === 'all'
                      ? 'No requests yet'
                      : `No ${ACCESS_REQUEST_STATUS_LABELS[status].toLowerCase()} requests`
              }
              status={requestsBlocked && !searchPending ? requestsError : undefined}
            >
              {!searchPending &&
                requestPages?.pages
                  .flatMap((page) => page.requests)
                  .map((request) => (
                    <ActivityRow
                      key={request.id}
                      title={request.targetLabel}
                      detail={`${request.filedBy ? `Filed by ${request.filedBy.name} for ` : ''}${request.requester.name || request.requester.email} · ${formatDate(new Date(request.createdAt))}`}
                      textMetadata={<Badge>{ACCESS_REQUEST_STATUS_LABELS[request.status]}</Badge>}
                      onOpen={() =>
                        void setParams({ 'request-id': request.id }, { history: 'push' })
                      }
                    />
                  ))}
            </SettingsList>
          )}
          {!searchPending &&
            !requestsBlocked &&
            requests.isError &&
            !requests.isFetchNextPageError &&
            requestsError}
          {!searchPending && (
            <SettingsListPagination
              {...requests}
              hasNextPage={!requestsBlocked && requests.hasNextPage}
              fallback="Couldn't load more requests"
            />
          )}
        </>
      )}
      {params['request-id'] && (
        <AccessRequestReview
          key={params['request-id']}
          organizationId={organizationId}
          requestId={params['request-id']}
          onClose={() => void setParams({ 'request-id': null })}
        />
      )}
    </SettingsPanel>
  )
}
