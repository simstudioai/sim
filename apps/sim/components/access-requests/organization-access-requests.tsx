'use client'

import type { ReactNode } from 'react'
import { ActivityRow, Badge, ChipDropdown, type ChipDropdownOption, Switch } from '@sim/emcn'
import { formatDate } from '@sim/utils/formatting'
import { useQueryStates } from 'nuqs'
import { AccessRequestReview } from '@/components/access-requests/access-request-review'
import {
  accessRequestUrlOptions,
  accessReviewSearchParams,
  organizationAccessRequestIdParam,
} from '@/components/access-requests/search-params'
import { ACCESS_REQUEST_STATUS_LABELS } from '@/components/access-requests/status'
import { QueryLoadError } from '@/components/resource-states'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsListPagination } from '@/components/settings/settings-list-pagination'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { ACCESS_REQUEST_MAX_SEARCH_LENGTH } from '@/lib/access-requests/constants'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { AccessRequestRecord, AccessRequestStatus } from '@/lib/api/contracts/access-requests'
import { countLabel } from '@/lib/core/utils/count-label'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  useAccessRequestSettings,
  useOrganizationAccessRequestPages,
  useUpdateAccessRequestSettings,
} from '@/hooks/queries/access-requests'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

/** Who asked: the first person, and how many asked for the same workspace after them. */
function requestersLabel({ requester, requesters }: AccessRequestRecord): string {
  const others = requesters.length - 1
  const first = requester.name || requester.email
  return others > 0 ? `${first} and ${countLabel(others, 'other')}` : first
}

interface OrganizationAccessRequestsProps {
  organizationId: string
  actions?: SettingsAction[]
  /** The page's view tabs, under the title. */
  tabs?: ReactNode
}

const STATUS_OPTIONS: ChipDropdownOption<AccessRequestStatus | 'all'>[] = [
  ...(Object.keys(ACCESS_REQUEST_STATUS_LABELS) as AccessRequestStatus[]).map((value) => ({
    value,
    label: ACCESS_REQUEST_STATUS_LABELS[value],
  })),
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
  const requestView = useSettingsSubview({ idParam: organizationAccessRequestIdParam.key })
  const searchTerm = params['request-search']
  const setSearchTerm = useDebouncedSearchSetter((value, options) =>
    setParams({ 'request-search': value }, options)
  )
  const debouncedSearch = useSearchFilterValue(searchTerm, SEARCH_DEBOUNCE_MS).trim()
  const searchPending = searchTerm.trim() !== debouncedSearch
  const status = params['request-status']
  const requests = useOrganizationAccessRequestPages(organizationId, status, debouncedSearch)
  const requestsBlocked = isBlockingQueryError(requests)
  const requestPages = requestsBlocked ? undefined : requests.data
  const requestsError = <QueryLoadError query={requests} fallback="Couldn't load requests" />
  const settings = useAccessRequestSettings(organizationId)
  const updateSettings = useUpdateAccessRequestSettings(organizationId)
  const requestLabel =
    status === 'all' ? 'All requests' : `${ACCESS_REQUEST_STATUS_LABELS[status]} requests`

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
            onChange={(value) => void setParams({ 'request-status': value })}
            options={STATUS_OPTIONS}
            aria-label='Filter request status'
            variant='ghost'
            edge='end'
          />
        ),
      }}
      tabs={tabs}
    >
      {/* Policy leads, and the list waits for its read so the page lands at once. */}
      {settings.isPending ? null : (
        <>
          {!settings.data ? (
            <QueryLoadError query={settings} fallback="Couldn't load request settings" />
          ) : (
            <SettingsSection label='Policy'>
              <SettingsRow
                label='Allow requests'
                htmlFor='allow-access-requests'
                description={
                  settings.data.allowRequests === false
                    ? 'New requests and approvals are paused. Pending requests can still be declined'
                    : undefined
                }
              >
                <Switch
                  id='allow-access-requests'
                  checked={settings.data.allowRequests}
                  onCheckedChange={(checked) =>
                    updateSettings.mutate(checked, {
                      onError: (error) => toastError("Couldn't update request settings", error),
                    })
                  }
                  disabled={updateSettings.isPending}
                />
              </SettingsRow>
            </SettingsSection>
          )}
          <SettingsList
            title={requestLabel}
            empty={
              searchPending || requests.isPending
                ? null
                : debouncedSearch
                  ? 'No matching requests'
                  : status === 'pending'
                    ? 'No pending requests'
                    : status === 'all'
                      ? 'No requests yet'
                      : `No ${ACCESS_REQUEST_STATUS_LABELS[status].toLowerCase()} requests`
            }
            status={requestsBlocked && !searchPending && requestsError}
          >
            {!searchPending &&
              requestPages?.pages
                .flatMap((page) => page.requests)
                .map((request) => (
                  <ActivityRow
                    key={request.id}
                    title={request.targetLabel}
                    detail={`${request.filedBy && request.requesters.length === 1 ? `Filed by ${request.filedBy.name} for ` : ''}${requestersLabel(request)} · ${formatDate(new Date(request.createdAt))}`}
                    textMetadata={<Badge>{ACCESS_REQUEST_STATUS_LABELS[request.status]}</Badge>}
                    aria-label={`Review ${request.targetLabel} request from ${requestersLabel(request)}`}
                    onOpen={() => requestView.open(request.id)}
                  />
                ))}
          </SettingsList>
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
      {requestView.id && (
        <AccessRequestReview
          key={requestView.id}
          organizationId={organizationId}
          requestId={requestView.id}
          onClose={() => requestView.close()}
        />
      )}
    </SettingsPanel>
  )
}
