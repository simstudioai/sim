'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { Pagination } from '@sim/emcn/pagination'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice, StatusTag } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { MyRequestModal } from '@/app/(product)/_components/access-requests/my-request-modal'
import { RequestAccessModal } from '@/app/(product)/_components/request-access-modal/request-access-modal'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { Muted } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRow } from '@/app/(product)/_components/settings-parts/settings-section'
import type { RequestScope, RequestTarget, useMyRequests } from '@/app/(product)/_lib/data/requests'
import { useRequestsUrl } from '@/app/(product)/_lib/data/requests'

interface MyRequestsProps {
  scope: RequestScope
  view: 'requests' | 'catalog'
  mine: ReturnType<typeof useMyRequests>
}

export function MyRequests({ scope, view, mine }: MyRequestsProps) {
  const { params, setParams } = useRequestsUrl(false)
  const [asking, setAsking] = useState<{ target: RequestTarget; label: string } | null>(null)
  const viewRequest = (requestId: string) => void setParams({ requestId }, { history: 'push' })
  return (
    <>
      {view === 'catalog' && mine.hasOrganization && (
        <ControlBar
          search={
            <SearchField
              variant='quiet'
              label='Search access'
              placeholder='Search features, integrations, and models…'
              value={mine.search}
              onValueChange={mine.setSearch}
            />
          }
        />
      )}
      {mine.paused && (
        <Muted>
          Your organization has paused new requests; your request history stays available
        </Muted>
      )}
      {mine.searching || mine.loading ? null : mine.error ? (
        <FailureNotice
          title='Failed to load access requests'
          message={mine.error.message}
          retrying={mine.fetching}
          onRetry={mine.retry}
        />
      ) : view === 'requests' ? (
        <SettingsList
          title='My requests'
          empty={
            mine.rows.length > 0
              ? undefined
              : mine.page > 0
                ? {
                    title: 'No requests on this page',
                    description: 'Go to the previous page to see your requests',
                  }
                : { title: 'No requests yet', description: 'Requests you send appear here' }
          }
        >
          {mine.rows.map((row) => (
            <SettingsRow key={row.id} label={row.title} description={row.date}>
              <>
                <StatusTag label={row.status.label} intent={row.status.intent} />
                <Button onClick={() => viewRequest(row.id)}>View</Button>
              </>
            </SettingsRow>
          ))}
        </SettingsList>
      ) : (
        <SettingsList
          title='Browse access'
          empty={
            !mine.hasOrganization
              ? { title: 'Access requests are available in organization workspaces' }
              : mine.entries.length > 0
                ? undefined
                : {
                    title: mine.query
                      ? 'No matching requests'
                      : mine.page > 0
                        ? 'No more access to request'
                        : 'Nothing to request in this organization',
                    action: mine.query ? (
                      <Button onClick={() => mine.setSearch('')}>Clear search</Button>
                    ) : undefined,
                  }
          }
        >
          {mine.entries.map((entry) => (
            <SettingsRow key={entry.key} label={entry.label}>
              <>
                {entry.state === 'allowed' && <StatusTag label='Available' />}
                {entry.state === 'requestable' && entry.pendingRequestId ? (
                  <Button onClick={() => viewRequest(entry.pendingRequestId ?? '')}>
                    View request
                  </Button>
                ) : (
                  entry.state === 'requestable' &&
                  mine.catalogEnabled && (
                    <Button onClick={() => setAsking({ target: entry.target, label: entry.label })}>
                      {entry.target.kind === 'usage_limit' ? 'Request increase' : 'Request access'}
                    </Button>
                  )
                )}
              </>
            </SettingsRow>
          ))}
        </SettingsList>
      )}
      {(mine.page > 0 || mine.hasMore) && (
        <Pagination
          label='Access requests pages'
          page={mine.page + 1}
          hasNext={mine.hasMore}
          disabled={mine.fetching || mine.searching}
          onPageChange={(next) => mine.setPage(next - 1)}
        />
      )}
      {params.requestId && (
        <MyRequestModal
          key={params.requestId}
          scope={scope}
          requestId={params.requestId}
          onClose={() => void setParams({ requestId: null })}
        />
      )}
      {asking && (
        <RequestAccessModal
          scope={scope}
          target={asking.target}
          label={asking.label}
          onViewRequest={viewRequest}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  )
}
