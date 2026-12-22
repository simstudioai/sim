'use client'

import { ActivityRow } from '@sim/emcn/activity-row'
import { SidePanelSection } from '@sim/emcn/side-panel'
import { FailureNotice, InlineNotice, StatusText } from '@sim/emcn/status'
import { RecordRows } from '@/app/(product)/_components/workspace/record-rows/record-rows'
import { useViewerTimeZone } from '@/app/(product)/_components/workspace/workspace-session/workspace-session'
import { useMinuteClock } from '@/app/(product)/_lib/data/clock'
import {
  CONNECTOR_SYNC_STALE_LOCK_TTL_MS,
  type ConnectorData,
  getConnectorSyncState,
  MEMBER_SYNC_STALE_LOCK_TTL_MS,
  type MemberSyncLogData,
  type SyncLogData,
  useConnectorDetail,
} from '@/app/(product)/_lib/data/knowledge/connectors'
import { formatTimestamp, LOCALE } from '@/app/(product)/_lib/shared/time'

type LogState = 'running' | 'interrupted' | 'failed' | 'completed' | 'partial' | 'continuing'

const LOG_LABELS: Record<LogState, string> = {
  running: 'Syncing',
  interrupted: 'Interrupted',
  failed: 'Failed',
  completed: 'Completed',
  partial: 'Partial',
  continuing: 'Continuing',
}

/** A reclaimed stale lock leaves a started row behind; each engine judges it by its own TTL. */
function logState(
  log: Pick<SyncLogData, 'status' | 'startedAt'>,
  ttl: number,
  now: number | null
): LogState {
  if (log.status !== 'started') return log.status
  return now !== null && now - new Date(log.startedAt).getTime() > ttl ? 'interrupted' : 'running'
}

function counted(count: number, one: string, many: string) {
  return `${count.toLocaleString(LOCALE)} ${count === 1 ? one : many}`
}

interface LogRowProps {
  startedAt: string
  state: LogState
  description?: string
  notice?: string | null
}

function LogRow({ startedAt, state, description, notice }: LogRowProps) {
  const timeZone = useViewerTimeZone()
  const detail = [description, notice].filter(Boolean).join(' · ')
  return (
    <ActivityRow
      readOnly
      title={formatTimestamp(new Date(startedAt).getTime(), timeZone)}
      wrapDetail
      detailContent={
        <span>
          <StatusText
            label={LOG_LABELS[state]}
            intent={state === 'failed' ? 'danger' : state === 'running' ? 'info' : 'neutral'}
          />
          {detail && ` · ${detail}`}
        </span>
      }
    />
  )
}

function SyncLogs({ logs, now }: { logs: SyncLogData[]; now: number | null }) {
  return (
    <RecordRows label='Syncs' empty='No syncs yet'>
      {logs.map((log) => {
        const continuing =
          log.status === 'partial' &&
          log.listedCount === null &&
          log.docsFailed === 0 &&
          !log.errorMessage
        const state = continuing
          ? 'continuing'
          : logState(log, CONNECTOR_SYNC_STALE_LOCK_TTL_MS, now)
        const changes = [
          log.docsAdded > 0 && `${log.docsAdded} added`,
          log.docsUpdated > 0 && `${log.docsUpdated} updated`,
          log.docsDeleted > 0 && `${log.docsDeleted} deleted`,
          log.docsFailed > 0 && `${log.docsFailed} failed`,
          log.docsSkipped > 0 && `${log.docsSkipped} skipped`,
        ]
          .filter(Boolean)
          .join(' · ')
        return (
          <LogRow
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
    </RecordRows>
  )
}

interface MemberLogsProps {
  logs: MemberSyncLogData[]
  suspended: number
  stale: number
  now: number | null
}

/** Several partial member runs can form one drain; they are not failed syncs. */
function MemberLogs({ logs, suspended, stale, now }: MemberLogsProps) {
  const warnings = [
    suspended > 0 &&
      `${suspended} ${suspended === 1 ? 'account needs' : 'accounts need'} reconnecting`,
    stale > 0 && `${counted(stale, 'account', 'accounts')} not synced recently`,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <>
      {warnings && <InlineNotice intent='warning' message={warnings} />}
      <RecordRows label='Member syncs' empty='No syncs yet'>
        {logs.map((log) => {
          const continuing =
            log.status === 'partial' &&
            log.membersIncomplete > 0 &&
            log.membersFailed === 0 &&
            log.docsFailed === 0 &&
            log.processingDispatchFailed === 0 &&
            !log.errorMessage
          const state = continuing
            ? 'continuing'
            : logState(log, MEMBER_SYNC_STALE_LOCK_TTL_MS, now)
          const changes = [
            log.docsAdded > 0 && `${log.docsAdded} added`,
            log.docsUpdated > 0 && `${log.docsUpdated} updated`,
            log.docsTombstoned + log.docsPurged > 0 &&
              `${log.docsTombstoned + log.docsPurged} deleted`,
            (log.docsFailed ?? 0) > 0 && `${log.docsFailed} failed`,
            (log.processingDispatchFailed ?? 0) > 0 &&
              `${log.processingDispatchFailed} failed to queue`,
          ]
            .filter(Boolean)
            .join(' · ')
          const description = [
            changes || (continuing || log.errorMessage ? undefined : 'No changes'),
            log.membersFailed > 0 && `${counted(log.membersFailed, 'account', 'accounts')} failed`,
            log.membersIncomplete > 0 &&
              `${counted(log.membersIncomplete, 'account', 'accounts')} incomplete`,
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <LogRow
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
        })}
      </RecordRows>
    </>
  )
}

interface ConnectorHistoryProps {
  knowledgeBaseId: string
  connector: ConnectorData
}

/**
 * A connector's syncs, each with its outcome and what it changed. A per-member connector also says
 * which member accounts need attention.
 */
export function ConnectorHistory({ knowledgeBaseId, connector }: ConnectorHistoryProps) {
  const detail = useConnectorDetail(knowledgeBaseId, connector.id)
  const state = getConnectorSyncState(connector)
  const now = useMinuteClock()

  return (
    <SidePanelSection>
      {detail.isError ? (
        <FailureNotice
          message='Could not load sync history'
          retrying={detail.isFetching}
          onRetry={() => void detail.refetch()}
        />
      ) : detail.isLoading ||
        detail.isPlaceholderData ||
        !detail.data ? null : state.syncsPerMember ? (
        <MemberLogs
          logs={detail.data.memberSyncLogs ?? []}
          suspended={detail.data.members?.suspended ?? 0}
          stale={detail.data.members?.stale ?? 0}
          now={now}
        />
      ) : (
        <SyncLogs logs={detail.data.syncLogs ?? []} now={now} />
      )}
    </SidePanelSection>
  )
}
