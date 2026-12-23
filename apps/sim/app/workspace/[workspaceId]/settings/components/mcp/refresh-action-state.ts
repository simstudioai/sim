import type { MutationStatus } from '@tanstack/react-query'
import type { SettingsAction } from '@/components/settings/settings-header'
import type { RefreshMcpServerResult } from '@/lib/api/contracts/mcp'

interface RefreshActionStateInput {
  mutationStatus: MutationStatus
  connectionStatus?: RefreshMcpServerResult['status']
  workflowsUpdated?: number
}

type RefreshActionState = Pick<SettingsAction, 'label' | 'textTone' | 'disabled'>

export function getRefreshActionState({
  mutationStatus,
  connectionStatus,
  workflowsUpdated,
}: RefreshActionStateInput): RefreshActionState {
  if (mutationStatus === 'pending') {
    return { label: 'Refreshing…', textTone: undefined, disabled: true }
  }

  if (
    mutationStatus === 'error' ||
    (mutationStatus === 'success' && connectionStatus !== 'connected')
  ) {
    return { label: 'Failed', textTone: 'error', disabled: false }
  }

  if (mutationStatus === 'success') {
    const text = workflowsUpdated
      ? `Synced (${workflowsUpdated} workflow${workflowsUpdated === 1 ? '' : 's'})`
      : 'Refreshed'
    return { label: text, textTone: undefined, disabled: true }
  }

  return { label: 'Refresh tools', textTone: undefined, disabled: false }
}
