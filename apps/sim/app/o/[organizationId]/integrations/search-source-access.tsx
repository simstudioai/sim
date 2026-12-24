'use client'

import { RequestAccessAction } from '@/components/access-requests/request-access-action'
import { getAccessRequestTargetKey } from '@/lib/access-requests/targets'
import { LIVE_SEARCH_SOURCE_TYPES } from '@/lib/knowledge/live/source-catalog'
import type { LiveSearchProviderId } from '@/lib/knowledge/search/live-provider-catalog'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useDiscoverAccessRequests } from '@/hooks/queries/access-requests'

interface SearchSourceAccessProps {
  organizationId: string
  source: LiveSearchProviderId
  /** Whether the viewer has an account that Chat and workflows may still use. */
  connected: boolean
}

/** Says why the viewer can't search a source, and lets them ask an admin for access. */
export function SearchSourceAccess({ organizationId, source, connected }: SearchSourceAccessProps) {
  const name = LIVE_SEARCH_SOURCE_TYPES.find(([type]) => type === source)?.[1].name ?? source
  const scope = { kind: 'organization', organizationId } as const
  const target = { kind: 'search_source', id: source } as const
  const discovery = useDiscoverAccessRequests({
    ...scope,
    targetKind: target.kind,
    targetKey: getAccessRequestTargetKey(target),
    limit: 1,
    offset: 0,
  })
  const entry = discovery.data?.entries[0]
  /** A paused organization takes no new request, but an earlier one can still be followed. */
  const canRequest =
    entry?.state === 'requestable' && (discovery.data?.enabled || entry.pendingRequestId)

  return (
    <SettingsSection label='Sim Search'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <p className='min-w-0 flex-1 text-sm text-[var(--text-body)]'>
          {`You need access to search ${name} with Sim.`}
          {connected && ' Chat and workflows may still be able to use your account.'}
        </p>
        {canRequest && (
          <RequestAccessAction
            scope={scope}
            target={target}
            label={entry.label}
            pendingRequestId={entry.pendingRequestId}
            pendingRequestByAnother={entry.pendingRequestByAnother}
            variant='primary'
          />
        )}
      </div>
      {discovery.error && !discovery.data && (
        <SettingsQueryErrorState
          error={discovery.error}
          fallback='Failed to check whether you can request access'
          isRetrying={discovery.isFetching}
          onRetry={() => void discovery.refetch()}
          variant='inline'
        />
      )}
    </SettingsSection>
  )
}
