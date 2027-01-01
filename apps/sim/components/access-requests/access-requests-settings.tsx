'use client'

import { Chip, ChipSwitch, ChipTag } from '@sim/emcn'
import { Lock } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { MyAccessRequestDetails } from '@/components/access-requests/my-access-request-details'
import { OrganizationAccessRequests } from '@/components/access-requests/organization-access-requests'
import { RequestAccessAction } from '@/components/access-requests/request-access-action'
import {
  accessRequestSettingsSearchParams,
  accessRequestUrlOptions,
} from '@/components/access-requests/search-params'
import { accessRequestStatusLabel } from '@/components/access-requests/status'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { ACCESS_REQUEST_MAX_SEARCH_LENGTH } from '@/lib/access-requests/constants'
import { ACCESS_REQUEST_CATALOG_KINDS } from '@/lib/access-requests/types'
import type { AccessRequestScope } from '@/lib/api/contracts/access-requests'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import {
  ACCESS_REQUEST_PAGE_SIZE,
  useDiscoverAccessRequests,
  useMyAccessRequests,
} from '@/hooks/queries/access-requests'
import { useDebounce } from '@/hooks/use-debounce'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

interface AccessRequestsSettingsProps {
  scope: AccessRequestScope
  reviewOrganizationId?: string
  standalone?: boolean
}

export function AccessRequestsSettings({
  scope,
  reviewOrganizationId,
  standalone = false,
}: AccessRequestsSettingsProps) {
  const router = useRouter()
  const actions = standalone
    ? [{ text: 'Back to Sim', onSelect: () => router.push(APP_ENTRY_PATH) }]
    : undefined
  const [{ view: selectedView, search, page, requestId, kind }, setParams] = useQueryStates(
    accessRequestSettingsSearchParams,
    accessRequestUrlOptions
  )
  const view =
    selectedView === 'review' && !reviewOrganizationId
      ? 'requests'
      : (selectedView ?? (reviewOrganizationId ? 'review' : 'requests'))
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setParams({ search: value, page: 0 }, options)
  )
  const debouncedSearch = useDebounce(search.trim(), SEARCH_DEBOUNCE_MS)
  const searchPending = view === 'catalog' && search.trim() !== debouncedSearch
  const offset = page * ACCESS_REQUEST_PAGE_SIZE
  const requests = useMyAccessRequests(scope, offset, undefined, view === 'requests')
  const catalog = useDiscoverAccessRequests({
    ...scope,
    search: view === 'catalog' ? debouncedSearch : '',
    targetKind: view === 'catalog' ? (kind ?? undefined) : undefined,
    state: 'requestable',
    limit: view === 'catalog' ? ACCESS_REQUEST_PAGE_SIZE : 1,
    offset: view === 'catalog' ? offset : 0,
  })
  const currentQuery = view === 'requests' ? requests : catalog
  const showCatalog = view === 'catalog' || (catalog.isSuccess && catalog.data.entries.length > 0)
  const openRequest = (requestId: string) => void setParams({ requestId }, { history: 'push' })
  const requestsPaused =
    catalog.isSuccess && !catalog.data.enabled && Boolean(catalog.data.organizationId)
  return (
    <div className='flex flex-col gap-7'>
      {(showCatalog || reviewOrganizationId) && (
        <ChipSwitch
          aria-label='Access request views'
          options={[
            { value: 'requests', label: 'My requests' },
            ...(showCatalog ? [{ value: 'catalog' as const, label: 'Browse access' }] : []),
            ...(reviewOrganizationId
              ? [{ value: 'review' as const, label: 'Review requests' }]
              : []),
          ]}
          value={view}
          onChange={(value) =>
            void setParams({
              view: value,
              page: 0,
              kind: null,
              requestId: null,
              'request-id': null,
            })
          }
        />
      )}
      {view === 'review' && reviewOrganizationId ? (
        <OrganizationAccessRequests organizationId={reviewOrganizationId} actions={actions} />
      ) : (
        <SettingsPanel
          actions={actions}
          search={
            view === 'catalog' && catalog.data?.organizationId
              ? {
                  value: search,
                  onChange: setSearch,
                  placeholder: 'Search features, integrations, and models...',
                  maxLength: ACCESS_REQUEST_MAX_SEARCH_LENGTH,
                }
              : undefined
          }
        >
          {requestsPaused && (
            <p className='text-sm text-[var(--text-muted)]'>
              Access requests are paused for your organization.
            </p>
          )}
          {view === 'catalog' && kind && (
            <div className='flex items-center justify-between gap-2'>
              <p className='text-sm text-[var(--text-muted)]'>
                Showing {ACCESS_REQUEST_CATALOG_KINDS[kind]}
              </p>
              <Chip onClick={() => void setParams({ kind: null, page: 0 })}>Show all</Chip>
            </div>
          )}
          {searchPending || currentQuery.isPending ? (
            <SettingsEmptyState variant='inline'>
              <span role='status'>Loading...</span>
            </SettingsEmptyState>
          ) : currentQuery.isError ? (
            <SettingsQueryErrorState
              variant='inline'
              error={currentQuery.error}
              fallback='Failed to load access requests'
              isRetrying={currentQuery.isFetching}
              onRetry={() => void currentQuery.refetch()}
            />
          ) : view === 'requests' ? (
            <div className={RESOURCE_LIST_STACK}>
              {requests.data?.requests.length === 0 && (
                <SettingsEmptyState variant='inline'>
                  {page > 0 ? 'No requests on this page' : 'No requests yet'}
                </SettingsEmptyState>
              )}
              {requests.data?.requests.map((request) => (
                <SettingsResourceRow
                  key={request.id}
                  title={request.targetLabel}
                  description={new Date(request.createdAt).toLocaleDateString()}
                  badge={<ChipTag variant='gray'>{accessRequestStatusLabel(request)}</ChipTag>}
                  onClick={() => openRequest(request.id)}
                  clickLabel={`View request for ${request.targetLabel}`}
                />
              ))}
            </div>
          ) : !catalog.data?.organizationId ? (
            <SettingsEmptyState variant='inline'>
              Access requests are available in organization workspaces.
            </SettingsEmptyState>
          ) : (
            <div className={RESOURCE_LIST_STACK}>
              {catalog.data.entries.length === 0 && (
                <SettingsEmptyState variant='inline'>
                  <div className='flex flex-col items-center gap-2'>
                    <span>
                      {debouncedSearch
                        ? 'No results found'
                        : page > 0
                          ? 'No more access to request'
                          : `Nothing to request in this ${scope.kind}`}
                    </span>
                    {debouncedSearch && <Chip onClick={() => setSearch('')}>Clear search</Chip>}
                  </div>
                </SettingsEmptyState>
              )}
              {catalog.data.entries.map((entry) => {
                const open = entry.choices.filter(
                  (choice) => choice.state === 'requestable' && !choice.pendingRequestId
                )
                /** Someone who can already use it may still ask for the workspace's runs. */
                const forWorkspace =
                  entry.state === 'allowed'
                    ? open.find(({ requestedFor }) => requestedFor === 'workspace')
                    : undefined
                return (
                  <SettingsResourceRow
                    key={JSON.stringify(entry.target)}
                    icon={entry.state === 'allowed' ? undefined : <Lock />}
                    iconVariant='plain'
                    title={entry.label}
                    description={forWorkspace?.reason ?? undefined}
                    badge={
                      entry.state === 'allowed' ? (
                        <ChipTag variant='gray'>Available</ChipTag>
                      ) : undefined
                    }
                    trailing={
                      <div className='flex items-center gap-2'>
                        {catalog.data.enabled && entry.pendingRequestId && open[0] && (
                          <RequestAccessAction
                            scope={scope}
                            target={entry.target}
                            label={entry.label}
                            requestedFor={open[0].requestedFor}
                            onViewRequest={openRequest}
                          />
                        )}
                        {(entry.pendingRequestId ||
                          (catalog.data.enabled &&
                            (entry.choices.length > 0
                              ? open.length > 0
                              : entry.state === 'requestable'))) && (
                          <RequestAccessAction
                            scope={scope}
                            target={entry.target}
                            label={entry.label}
                            pendingRequestId={entry.pendingRequestId}
                            pendingRequestByAnother={entry.pendingRequestByAnother}
                            requestedFor={forWorkspace?.requestedFor}
                            onViewRequest={openRequest}
                          />
                        )}
                      </div>
                    }
                  />
                )
              })}
            </div>
          )}
          {(page > 0 || currentQuery.data?.hasMore) && (
            <div className='flex items-center justify-between gap-2'>
              <Chip
                disabled={page === 0 || currentQuery.isFetching || searchPending}
                onClick={() => void setParams({ page: page - 1 })}
              >
                Previous
              </Chip>
              <span className='text-sm text-[var(--text-muted)]'>Page {page + 1}</span>
              <Chip
                disabled={!currentQuery.data?.hasMore || currentQuery.isFetching || searchPending}
                onClick={() => void setParams({ page: page + 1 })}
              >
                Next
              </Chip>
            </div>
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
      )}
    </div>
  )
}
