'use client'

import { ActivityRow, cn, EmptyLine } from '@sim/emcn'
import { format } from 'date-fns'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type {
  ConnectorData,
  ConnectorDetailData,
  ConnectorMemberSummary,
  MemberSyncLogData,
  SyncLogData,
} from '@/lib/api/contracts/knowledge/connectors'
import {
  CONNECTOR_SYNC_STALE_LOCK_TTL_MS,
  MEMBER_SYNC_STALE_LOCK_TTL_MS,
} from '@/lib/knowledge/connectors/sync-limits'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { useConnectorDetail } from '@/hooks/queries/kb/connectors'

interface ConnectorSyncHistoryProps {
  connector: ConnectorData
  knowledgeBaseId: string
  detail?: ConnectorDetailData
}

export function ConnectorSyncHistory({
  connector,
  knowledgeBaseId,
  detail,
}: ConnectorSyncHistoryProps) {
  const query = useConnectorDetail(
    detail ? undefined : knowledgeBaseId,
    detail ? undefined : connector.id
  )
  const isLoading = !detail && (query.isLoading || query.isPlaceholderData)
  const data = detail ?? query.data
  const loadError = !detail && query.isError && (
    <SettingsQueryErrorState
      error={query.error}
      fallback="Couldn't load sync history"
      isRetrying={query.isFetching}
      onRetry={() => void query.refetch()}
    />
  )
  if (!detail && isBlockingQueryError(query)) return loadError
  return (
    <>
      {loadError}
      {connector.accessMode === 'members' ? (
        <MemberSyncHistory
          logs={isLoading ? [] : (data?.memberSyncLogs ?? [])}
          members={isLoading ? undefined : data?.members}
          isLoading={isLoading}
        />
      ) : (
        <SyncHistory logs={isLoading ? [] : (data?.syncLogs ?? [])} isLoading={isLoading} />
      )}
    </>
  )
}

type SyncLogState = 'running' | 'interrupted' | 'failed' | 'completed' | 'partial' | 'continuing'

const SYNC_LOG_LABELS: Record<SyncLogState, string> = {
  running: 'In progress…',
  interrupted: 'Interrupted',
  failed: 'Failed',
  completed: 'Completed',
  partial: 'Partial',
  continuing: 'Continuing',
}

/** Reclaimed stale locks leave started log rows behind; both views use the engine's own TTL. */
function getSyncLogState(
  log: Pick<SyncLogData, 'status' | 'startedAt'>,
  staleLockTtl: number,
  now: number
): SyncLogState {
  switch (log.status) {
    case 'completed':
    case 'partial':
    case 'failed':
      return log.status
    case 'started':
      return now - new Date(log.startedAt).getTime() > staleLockTtl ? 'interrupted' : 'running'
  }
}

interface SyncHistoryRowProps {
  startedAt: string
  state: SyncLogState
  description?: string
  notice?: string | null
}

function SyncHistoryRow({ startedAt, state, description, notice }: SyncHistoryRowProps) {
  return (
    <ActivityRow
      readOnly
      flush
      title={
        <time dateTime={startedAt}>
          {format(new Date(startedAt), 'MMM d, h:mm a')}
          {state === 'completed' && <span className='sr-only'> · {SYNC_LOG_LABELS[state]}</span>}
        </time>
      }
      detail={[description, notice].filter(Boolean).join(' · ') || undefined}
      textMetadata={
        state === 'completed' ? undefined : (
          <span
            className={cn(
              'text-caption',
              state === 'failed' ? 'text-[var(--text-error)]' : 'text-[var(--text-muted)]'
            )}
          >
            {SYNC_LOG_LABELS[state]}
          </span>
        )
      }
    />
  )
}

interface SyncHistoryProps {
  logs: SyncLogData[]
  isLoading: boolean
}

function SyncHistory({ logs, isLoading }: SyncHistoryProps) {
  if (isLoading) return null
  if (logs.length === 0) return <EmptyLine>No sync history yet</EmptyLine>

  const now = Date.now()
  return (
    <div className='flex flex-col gap-0.5'>
      {logs.map((log) => {
        const continuing =
          log.status === 'partial' &&
          log.listedCount === null &&
          log.docsFailed === 0 &&
          !log.errorMessage
        const state = continuing
          ? 'continuing'
          : getSyncLogState(log, CONNECTOR_SYNC_STALE_LOCK_TTL_MS, now)
        const changes = [
          log.docsAdded > 0 && `${log.docsAdded.toLocaleString()} added`,
          log.docsUpdated > 0 && `${log.docsUpdated.toLocaleString()} updated`,
          log.docsDeleted > 0 && `${log.docsDeleted.toLocaleString()} deleted`,
          log.docsFailed > 0 && `${log.docsFailed.toLocaleString()} failed`,
          log.docsSkipped > 0 && `${log.docsSkipped.toLocaleString()} skipped`,
        ]
          .filter(Boolean)
          .join(' · ')
        return (
          <SyncHistoryRow
            key={log.id}
            startedAt={log.startedAt}
            state={state}
            notice={state === 'failed' ? undefined : log.errorMessage}
            description={
              state === 'failed'
                ? (log.errorMessage ?? undefined)
                : state === 'completed' || state === 'partial' || state === 'continuing'
                  ? changes ||
                    (state === 'continuing' || log.errorMessage ? undefined : 'No changes')
                  : undefined
            }
          />
        )
      })}
    </div>
  )
}

interface MemberSyncHistoryProps {
  logs: MemberSyncLogData[]
  members: ConnectorMemberSummary | undefined
  isLoading: boolean
}

/** Several partial member runs can form one drain; they are not failed syncs. */
function MemberSyncHistory({ logs, members, isLoading }: MemberSyncHistoryProps) {
  if (isLoading) return null

  const now = Date.now()
  const accountWarnings = [
    members &&
      members.suspended > 0 &&
      `${members.suspended.toLocaleString()} ${members.suspended === 1 ? 'account needs' : 'accounts need'} reconnecting`,
    members &&
      members.stale > 0 &&
      `${members.stale.toLocaleString()} ${members.stale === 1 ? 'account' : 'accounts'} not synced recently`,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className='flex flex-col gap-0.5'>
      {accountWarnings && <ActivityRow readOnly flush title={accountWarnings} />}
      {logs.length === 0 ? (
        <EmptyLine>No sync history yet</EmptyLine>
      ) : (
        logs.map((log) => {
          const continuing =
            log.status === 'partial' &&
            log.membersIncomplete > 0 &&
            log.membersFailed === 0 &&
            log.docsFailed === 0 &&
            log.processingDispatchFailed === 0 &&
            !log.errorMessage
          const state = continuing
            ? 'continuing'
            : getSyncLogState(log, MEMBER_SYNC_STALE_LOCK_TTL_MS, now)
          const changes = [
            log.docsAdded > 0 && `${log.docsAdded.toLocaleString()} added`,
            log.docsUpdated > 0 && `${log.docsUpdated.toLocaleString()} updated`,
            log.docsTombstoned + log.docsPurged > 0 &&
              `${(log.docsTombstoned + log.docsPurged).toLocaleString()} deleted`,
            (log.docsFailed ?? 0) > 0 && `${(log.docsFailed ?? 0).toLocaleString()} failed`,
            (log.processingDispatchFailed ?? 0) > 0 &&
              `${(log.processingDispatchFailed ?? 0).toLocaleString()} failed to queue`,
          ]
            .filter(Boolean)
            .join(' · ')
          const description = [
            changes || (continuing || log.errorMessage ? undefined : 'No changes'),
            log.membersFailed > 0 &&
              `${log.membersFailed.toLocaleString()} ${log.membersFailed === 1 ? 'account' : 'accounts'} failed`,
            log.membersIncomplete > 0 &&
              `${log.membersIncomplete.toLocaleString()} ${log.membersIncomplete === 1 ? 'account' : 'accounts'} incomplete`,
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <SyncHistoryRow
              key={log.id}
              startedAt={log.startedAt}
              state={state}
              notice={state === 'failed' ? undefined : log.errorMessage}
              description={
                state === 'failed'
                  ? (log.errorMessage ?? undefined)
                  : state === 'completed' || state === 'partial' || state === 'continuing'
                    ? description
                    : undefined
              }
            />
          )
        })
      )}
    </div>
  )
}
