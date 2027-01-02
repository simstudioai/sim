import { formatRelativeTime } from '@sim/utils/formatting'
import type { ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import type { StatusTone } from '@/app/workspace/[workspaceId]/components/resource/components/status-text'
import { isConnectorSyncingOrPending } from '@/hooks/queries/kb/connectors'

const MEMBER_STATUS = {
  idle: 'active',
  pending: 'pending',
  running: 'syncing',
  error: 'error',
  disabled: 'disabled',
} as const

/** A sync state in words, for every status but `active`, which reads as when it last synced. */
const STATUS_TEXT: Partial<Record<string, { label: string; tone: StatusTone }>> = {
  pending: { label: 'Queued', tone: 'active' },
  syncing: { label: 'Syncing', tone: 'active' },
  error: { label: 'Sync failed', tone: 'failed' },
  paused: { label: 'Paused', tone: 'settled' },
  disabled: { label: 'Sync stopped', tone: 'failed' },
}

/** Member sync runs independently; an explicit pause or disable still takes precedence. */
export function getConnectorSyncState(connector: ConnectorData) {
  const syncsPerMember = connector.accessMode === 'members'
  const syncInFlight = isConnectorSyncingOrPending(connector)
  const canResume = connector.status === 'paused' || connector.status === 'disabled'
  const memberSyncDisabled = syncsPerMember && connector.memberSyncStatus === 'disabled'
  const effectiveStatus =
    syncsPerMember && connector.status === 'active'
      ? MEMBER_STATUS[connector.memberSyncStatus]
      : connector.status
  const lastSyncAt = syncsPerMember ? connector.lastMemberSyncAt : connector.lastSyncAt

  return {
    syncsPerMember,
    syncInFlight,
    canResume,
    syncDisabled: syncInFlight || canResume || memberSyncDisabled,
    effectiveStatus,
    /** The one wording of the sync state, for the page's source chips and the sources list. */
    status: STATUS_TEXT[effectiveStatus] ?? {
      label: lastSyncAt ? `Synced ${formatRelativeTime(lastSyncAt)}` : 'Not synced yet',
      tone: 'settled' as const,
    },
    syncLabel:
      canResume || memberSyncDisabled
        ? 'Sync now'
        : connector.status === 'pending' ||
            (syncsPerMember && connector.memberSyncStatus === 'pending')
          ? 'Sync queued'
          : syncInFlight
            ? 'Syncing…'
            : 'Sync now',
    syncTooltip: canResume
      ? 'Resume to sync'
      : memberSyncDisabled
        ? 'Member sync is disabled'
        : undefined,
    lastSyncAt,
    nextSyncAt: syncsPerMember ? connector.nextMemberSyncAt : connector.nextSyncAt,
    lastSyncError: syncsPerMember
      ? (connector.lastMemberSyncError ?? connector.lastSyncError)
      : connector.lastSyncError,
  }
}
