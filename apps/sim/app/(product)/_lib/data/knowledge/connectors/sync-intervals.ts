import type { ConnectorAccessMode } from '@/lib/api/contracts/knowledge/connectors'
import { effectiveConnectorSyncIntervalMinutes } from '@/lib/knowledge/connectors/access-modes'

/** Explain when permission refresh requires a more frequent pass than content indexing. */
export function connectorSyncFrequencyHint(
  accessMode: ConnectorAccessMode,
  syncInterval: number,
  hasContentCredential: boolean
): string | undefined {
  if (accessMode === 'workspace') return undefined
  if (syncInterval === 0) {
    return 'Content and permissions update only when you sync. Documents become unavailable after 24 hours without a successful permission check.'
  }
  if (effectiveConnectorSyncIntervalMinutes(accessMode, syncInterval) === syncInterval) {
    return undefined
  }
  return accessMode === 'members' && hasContentCredential
    ? 'Content follows this schedule. Member permissions are still checked every hour.'
    : 'This source still syncs every hour to keep permissions up to date.'
}

/** The schedules a connector syncs on; Live needs the Max plan's connector access. */
export const SYNC_INTERVALS = [
  { label: 'Live', value: 5, requiresMax: true },
  { label: 'Every hour', value: 60, requiresMax: false },
  { label: 'Every 6 hours', value: 360, requiresMax: false },
  { label: 'Daily', value: 1440, requiresMax: false },
  { label: 'Weekly', value: 10080, requiresMax: false },
  { label: 'Manual only', value: 0, requiresMax: false },
] as const
