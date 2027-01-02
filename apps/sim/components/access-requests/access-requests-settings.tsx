'use client'

import { ActivityRow, Badge, ChipDropdown, ChipTabs, EmptyLine } from '@sim/emcn'
import { ArrowUpRight, Lock } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { MyAccessRequestDetails } from '@/components/access-requests/my-access-request-details'
import { OrganizationAccessRequests } from '@/components/access-requests/organization-access-requests'
import { RequestAccessAction } from '@/components/access-requests/request-access-action'
import {
  accessRequestSettingsSearchParams,
  accessRequestUrlOptions,
  workspaceAccessRequestIdParam,
} from '@/components/access-requests/search-params'
import { accessRequestStatusLabel } from '@/components/access-requests/status'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsListPagination } from '@/components/settings/settings-list-pagination'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { ACCESS_REQUEST_MAX_SEARCH_LENGTH } from '@/lib/access-requests/constants'
import {
  ACCESS_REQUEST_CATALOG_KINDS,
  type AccessRequestCatalogKind,
} from '@/lib/access-requests/types'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { AccessRequestScope } from '@/lib/api/contracts/access-requests'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  ACCESS_REQUEST_PAGE_SIZE,
  useDiscoverAccessRequestPages,
  useMyAccessRequestPages,
} from '@/hooks/queries/access-requests'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

interface AccessRequestsSettingsProps {
  scope: AccessRequestScope
  reviewOrganizationId?: string
  standalone?: boolean
}

/** Every kind, then each kind the catalog can narrow to. */
const CATALOG_KIND_OPTIONS: { value: 'all' | AccessRequestCatalogKind; label: string }[] = [
  { value: 'all', label: 'All access' },
  ...(Object.keys(ACCESS_REQUEST_CATALOG_KINDS) as AccessRequestCatalogKind[]).map((value) => ({
    value,
    label: ACCESS_REQUEST_CATALOG_KINDS[value],
  })),
]

export function AccessRequestsSettings({
  scope,
  reviewOrganizationId,
  standalone = false,
}: AccessRequestsSettingsProps) {
  const router = useRouter()
  const actions = standalone
    ? [{ label: 'Open Sim', icon: ArrowUpRight, onSelect: () => router.push(APP_ENTRY_PATH) }]
    : undefined
  const [{ view: selectedView, search, kind }, setParams] = useQueryStates(
    accessRequestSettingsSearchParams,
    accessRequestUrlOptions
  )
  const requestView = useSettingsSubview({ idParam: workspaceAccessRequestIdParam.key })
  const view =
    selectedView === 'review' && !reviewOrganizationId
      ? 'requests'
      : (selectedView ?? (reviewOrganizationId ? 'review' : 'requests'))
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setParams({ search: value }, options)
  )
  const debouncedSearch = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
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
                  edge='end'
                />
              ),
            }
          : undefined
      }
      tabs={tabs}
    >
      {requestsPaused && <EmptyLine>Access requests are paused for your organization</EmptyLine>}
      {currentQuery.error && (currentBlocked || !currentQuery.isFetchNextPageError) && (
        <QueryLoadError query={currentQuery} fallback="Couldn't load access requests" />
      )}
      {searchPending || !currentData ? null : view === 'requests' ? (
        <>
          <SettingsList empty='No requests yet'>
            {myRequests.map((request) => (
              <ActivityRow
                key={request.id}
                title={request.targetLabel}
                detail={formatDate(new Date(request.createdAt))}
                textMetadata={<Badge>{accessRequestStatusLabel(request)}</Badge>}
                onOpen={() => requestView.open(request.id)}
              />
            ))}
          </SettingsList>
          <SettingsListPagination {...requests} fallback="Couldn't load more requests" />
        </>
      ) : !catalogFirstPage?.organizationId ? (
        <EmptyLine>Access requests are available in organization workspaces</EmptyLine>
      ) : (
        <>
          <SettingsList
            empty={
              !debouncedSearch
                ? 'No access to request'
                : catalog.hasNextPage
                  ? undefined
                  : 'No matching access'
            }
          >
            {catalogEntries.map((entry) => {
              const open = entry.choices.filter(
                (choice) => choice.state === 'requestable' && !choice.pendingRequestId
              )
              /** Someone who can already use it may still ask for the workspace's runs. */
              const forWorkspace =
                entry.state === 'allowed'
                  ? open.find(({ requestedFor }) => requestedFor === 'workspace')
                  : undefined
              const showRequest =
                entry.pendingRequestId ||
                (catalogEnabled &&
                  (entry.choices.length > 0 ? open.length > 0 : entry.state === 'requestable'))
              return (
                <ActivityRow
                  key={JSON.stringify(entry.target)}
                  readOnly
                  leading={entry.state === 'allowed' ? undefined : <Lock />}
                  title={entry.label}
                  detail={forWorkspace?.reason ?? undefined}
                  textMetadata={entry.state === 'allowed' ? <Badge>Available</Badge> : undefined}
                  actions={
                    <>
                      {catalogEnabled && entry.pendingRequestId && open[0] && (
                        <RequestAccessAction
                          variant='border-shadow'
                          scope={scope}
                          target={entry.target}
                          label={entry.label}
                          requestedFor={open[0].requestedFor}
                          onViewRequest={requestView.open}
                        />
                      )}
                      {showRequest && (
                        <RequestAccessAction
                          variant='border-shadow'
                          scope={scope}
                          target={entry.target}
                          label={entry.label}
                          pendingRequestId={entry.pendingRequestId}
                          pendingRequestByAnother={entry.pendingRequestByAnother}
                          requestedFor={forWorkspace?.requestedFor}
                          onViewRequest={requestView.open}
                        />
                      )}
                    </>
                  }
                />
              )
            })}
          </SettingsList>
          <SettingsListPagination {...catalog} fallback="Couldn't load more access" />
        </>
      )}
      {requestView.id && (
        <MyAccessRequestDetails
          key={JSON.stringify([scope, requestView.id])}
          scope={scope}
          requestId={requestView.id}
          onClose={() => requestView.close()}
        />
      )}
    </SettingsPanel>
  )
}
