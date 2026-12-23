'use client'

import { ActivityRow, Badge, Chip, ChipDropdown, ChipTabs, EmptyLine } from '@sim/emcn'
import { ArrowLeft, Lock } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { MyAccessRequestDetails } from '@/components/access-requests/my-access-request-details'
import { OrganizationAccessRequests } from '@/components/access-requests/organization-access-requests'
import { RequestAccessAction } from '@/components/access-requests/request-access-action'
import {
  accessRequestSettingsSearchParams,
  accessRequestUrlOptions,
} from '@/components/access-requests/search-params'
import { ACCESS_REQUEST_STATUS_LABELS } from '@/components/access-requests/status'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { ACCESS_REQUEST_MAX_SEARCH_LENGTH } from '@/lib/access-requests/constants'
import {
  ACCESS_REQUEST_CATALOG_KINDS,
  type AccessRequestCatalogKind,
} from '@/lib/access-requests/types'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { AccessRequestScope } from '@/lib/api/contracts/access-requests'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import {
  ACCESS_REQUEST_PAGE_SIZE,
  useDiscoverAccessRequestPages,
  useMyAccessRequestPages,
} from '@/hooks/queries/access-requests'
import { useDebounce } from '@/hooks/use-debounce'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

interface AccessRequestsSettingsProps {
  scope: AccessRequestScope
  reviewOrganizationId?: string
  standalone?: boolean
}

/** Every kind, then each kind the catalog can narrow to. */
const CATALOG_KIND_OPTIONS: { value: 'all' | AccessRequestCatalogKind; label: string }[] = [
  { value: 'all', label: 'All access' },
  ...(Object.entries(ACCESS_REQUEST_CATALOG_KINDS) as [AccessRequestCatalogKind, string][]).map(
    ([value, label]) => ({
      value,
      label: `${label.charAt(0).toUpperCase()}${label.slice(1)}`,
    })
  ),
]

export function AccessRequestsSettings({
  scope,
  reviewOrganizationId,
  standalone = false,
}: AccessRequestsSettingsProps) {
  const router = useRouter()
  const actions = standalone
    ? [{ label: 'Back to Sim', icon: ArrowLeft, onSelect: () => router.push(APP_ENTRY_PATH) }]
    : undefined
  const [{ view: selectedView, search, requestId, kind }, setParams] = useQueryStates(
    accessRequestSettingsSearchParams,
    accessRequestUrlOptions
  )
  const view =
    selectedView === 'review' && !reviewOrganizationId
      ? 'requests'
      : (selectedView ?? (reviewOrganizationId ? 'review' : 'requests'))
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setParams({ search: value }, options)
  )
  const debouncedSearch = useDebounce(search.trim(), SEARCH_DEBOUNCE_MS)
  const searchPending = view === 'catalog' && search.trim() !== debouncedSearch
  const requests = useMyAccessRequestPages(scope, view === 'requests')
  /** Off the catalog view, one entry is enough to learn whether to offer the tab. */
  const catalog = useDiscoverAccessRequestPages({
    ...scope,
    search: view === 'catalog' ? debouncedSearch : '',
    targetKind: view === 'catalog' ? (kind ?? undefined) : undefined,
    state: 'requestable',
    limit: view === 'catalog' ? ACCESS_REQUEST_PAGE_SIZE : 1,
  })
  const requestsBlocked = isBlockingQueryError(requests)
  const catalogBlocked = isBlockingQueryError(catalog)
  const requestsData = requestsBlocked ? undefined : requests.data
  const catalogData = catalogBlocked ? undefined : catalog.data
  const catalogFirstPage = catalogData?.pages[0]
  const catalogEntries = catalogData?.pages.flatMap((page) => page.entries) ?? []
  const myRequests = requestsData?.pages.flatMap((page) => page.requests) ?? []
  const currentQuery = view === 'requests' ? requests : catalog
  const currentBlocked = view === 'requests' ? requestsBlocked : catalogBlocked
  const currentData = view === 'requests' ? requestsData : catalogData
  const showCatalog = view === 'catalog' || catalogEntries.length > 0
  const requestsPaused =
    catalogFirstPage !== undefined &&
    !catalogFirstPage.enabled &&
    Boolean(catalogFirstPage.organizationId)
  const catalogEnabled = catalogFirstPage?.enabled ?? false

  const tabs =
    showCatalog || reviewOrganizationId ? (
      <ChipTabs
        aria-label='Access request views'
        options={[
          { value: 'requests', label: 'My requests' },
          ...(showCatalog ? [{ value: 'catalog' as const, label: 'Browse access' }] : []),
          ...(reviewOrganizationId ? [{ value: 'review' as const, label: 'Review requests' }] : []),
        ]}
        value={view}
        onChange={(value) =>
          void setParams({
            view: value,
            kind: null,
            requestId: null,
            'request-id': null,
          })
        }
      />
    ) : null

  if (view === 'review' && reviewOrganizationId) {
    return (
      <OrganizationAccessRequests
        organizationId={reviewOrganizationId}
        actions={actions}
        tabs={tabs}
      />
    )
  }

  return (
    <SettingsPanel
      actions={actions}
      search={
        view === 'catalog' && catalogFirstPage?.organizationId
          ? {
              value: search,
              onChange: setSearch,
              placeholder: 'Search features, integrations, and models…',
              maxLength: ACCESS_REQUEST_MAX_SEARCH_LENGTH,
              trailing: (
                <ChipDropdown
                  value={kind ?? 'all'}
                  onChange={(value) =>
                    void setParams({
                      kind: value === 'all' ? null : value,
                    })
                  }
                  options={CATALOG_KIND_OPTIONS}
                  aria-label='Filter access kind'
                  variant='ghost'
                />
              ),
            }
          : undefined
      }
    >
      {tabs}
      {requestsPaused && <EmptyLine>Access requests are paused for your organization</EmptyLine>}
      {currentQuery.error && (currentBlocked || !currentQuery.isFetchNextPageError) && (
        <SettingsQueryErrorState
          error={currentQuery.error}
          fallback="Couldn't load access requests"
          isRetrying={currentQuery.isFetching}
          onRetry={() => void currentQuery.refetch()}
        />
      )}
      {searchPending || !currentData ? null : view === 'requests' ? (
        <>
          <SettingsList empty='No requests yet'>
            {myRequests.map((request) => (
              <ActivityRow
                key={request.id}
                title={request.targetLabel}
                detail={formatDate(new Date(request.createdAt))}
                textMetadata={<Badge>{ACCESS_REQUEST_STATUS_LABELS[request.status]}</Badge>}
                onOpen={() => void setParams({ requestId: request.id }, { history: 'push' })}
              />
            ))}
          </SettingsList>
          <SettingsListPagination {...requests} fallback="Couldn't load more requests" />
        </>
      ) : !catalogFirstPage?.organizationId ? (
        <EmptyLine>Access requests are available in organization workspaces</EmptyLine>
      ) : debouncedSearch && catalogEntries.length === 0 && !catalog.hasNextPage ? (
        <EmptyLine>No matching access</EmptyLine>
      ) : (
        <>
          <SettingsList
            empty='No access to request'
            actions={
              debouncedSearch ? <Chip onClick={() => setSearch('')}>Clear search</Chip> : undefined
            }
          >
            {catalogEntries.map((entry) => (
              <ActivityRow
                key={JSON.stringify(entry.target)}
                readOnly
                leading={entry.state === 'allowed' ? undefined : <Lock />}
                title={entry.label}
                textMetadata={entry.state === 'allowed' ? <Badge>Available</Badge> : undefined}
                actions={
                  entry.state === 'requestable' && (catalogEnabled || entry.pendingRequestId) ? (
                    <RequestAccessAction
                      variant='border-shadow'
                      scope={scope}
                      target={entry.target}
                      label={entry.label}
                      pendingRequestId={entry.pendingRequestId}
                      pendingRequestByAnother={entry.pendingRequestByAnother}
                      onViewRequest={(requestId) =>
                        void setParams({ requestId }, { history: 'push' })
                      }
                    />
                  ) : undefined
                }
              />
            ))}
          </SettingsList>
          <SettingsListPagination {...catalog} fallback="Couldn't load more access" />
        </>
      )}
      {requestId && (
        <MyAccessRequestDetails
          key={JSON.stringify([scope, requestId])}
          scope={scope}
          requestId={requestId}
          onClose={() => void setParams({ requestId: null })}
        />
      )}
    </SettingsPanel>
  )
}
