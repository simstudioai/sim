'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { Pagination } from '@sim/emcn/pagination'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { MyRequestModal } from '@/app/(product)/_components/access-requests/my-request-modal'
import { RequestAccessModal } from '@/app/(product)/_components/request-access-modal/request-access-modal'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { Muted } from '@/app/(product)/_components/settings-parts/settings-parts'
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
          title='Sent'
          empty={mine.page > 0 ? 'No requests on this page' : 'No requests yet'}
        >
          {mine.rows.map((row) => (
            <ActivityRow
              key={row.id}
              density='comfortable'
              title={row.title}
              detail={row.date}
              textMetadata={row.status.label}
              onOpen={() => viewRequest(row.id)}
            />
          ))}
        </SettingsList>
      ) : (
        <SettingsList
          title='Access'
          empty={
            !mine.hasOrganization
              ? 'Access requests are available in organization workspaces'
              : mine.query
                ? 'No matching access'
                : mine.page > 0
                  ? 'No more access to request'
                  : 'Nothing to request in this organization'
          }
        >
          {mine.hasOrganization &&
            mine.entries.map((entry) =>
              entry.state === 'requestable' && entry.pendingRequestId ? (
                <ActivityRow
                  key={entry.key}
                  density='comfortable'
                  title={entry.label}
                  textMetadata='Requested'
                  onOpen={() => viewRequest(entry.pendingRequestId ?? '')}
                />
              ) : (
                <ActivityRow
                  key={entry.key}
                  density='comfortable'
                  readOnly
                  title={entry.label}
                  textMetadata={entry.state === 'allowed' ? 'Available' : undefined}
                  actions={
                    entry.state === 'requestable' && mine.catalogEnabled ? (
                      <Button
                        iconLeft='lock'
                        onClick={() => setAsking({ target: entry.target, label: entry.label })}
                      >
                        {entry.target.kind === 'usage_limit'
                          ? 'Request increase'
                          : 'Request access'}
                      </Button>
                    ) : undefined
                  }
                />
              )
            )}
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
