import {
  type ConnectorData,
  getConnectorSyncState,
} from '@/app/(product)/_lib/data/knowledge/connectors'
import { plural } from '@/app/(product)/_lib/shared/plural'
import { formatRelativeTime } from '@/app/(product)/_lib/shared/time'

/** A connector's brand mark: the design system names its providers with underscores. */
export function connectorMark(connectorType: string) {
  return connectorType.replaceAll('-', '_')
}

interface ConnectorState {
  label: string
  intent: 'neutral' | 'info' | 'warning' | 'danger'
  /** Why the source refused, when its last sync failed. */
  reason?: string | null
}

const SYNC_STATES: Readonly<Record<string, ConnectorState>> = {
  pending: { label: 'Queued', intent: 'info' },
  syncing: { label: 'Syncing', intent: 'info' },
  error: { label: 'Sync failed', intent: 'danger' },
  paused: { label: 'Paused', intent: 'neutral' },
  disabled: { label: 'Sync stopped', intent: 'danger' },
}

/** Where a connector stands: what it needs from the viewer, then its sync, then when it last ran. */
export function connectorState(connector: ConnectorData, now: number | null): ConnectorState {
  if (connector.viewerMembership && connector.viewerMembership !== 'connected')
    return { label: 'Account not connected', intent: 'warning' }
  if (connector.accessRewritePending) return { label: 'Updating access', intent: 'info' }
  const { effectiveStatus, lastSyncAt, lastSyncError } = getConnectorSyncState(connector)
  const state = SYNC_STATES[effectiveStatus]
  if (state) return state.intent === 'danger' ? { ...state, reason: lastSyncError } : state
  return {
    label: lastSyncAt
      ? `Synced ${formatRelativeTime(new Date(lastSyncAt).getTime(), now)}`
      : 'Not synced yet',
    intent: 'neutral',
  }
}

/** How long until a future run, at the coarsest unit that says it. */
function untilLabel(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `in ${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `in ${hours}hr${hours === 1 ? '' : 's'}`
  return `in ${Math.round(hours / 24)}d`
}

/** A connector's size and its next run, which follow its state where there is room for them. */
export function connectorSchedule(connector: ConnectorData, now: number | null): string[] {
  const { nextSyncAt, syncInFlight, syncsPerMember } = getConnectorSyncState(connector)
  const schedule: string[] = []
  if (!syncsPerMember && connector.lastSyncDocCount !== null)
    schedule.push(plural(connector.lastSyncDocCount, 'document'))
  if (nextSyncAt && now !== null && connector.status === 'active' && !syncInFlight) {
    const wait = new Date(nextSyncAt).getTime() - now
    schedule.push(wait <= 0 ? 'Next sync pending' : `Next sync ${untilLabel(wait)}`)
  }
  return schedule
}
