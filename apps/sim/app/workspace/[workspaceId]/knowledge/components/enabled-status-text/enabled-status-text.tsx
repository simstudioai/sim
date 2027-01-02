import { Ban, Circle } from '@sim/emcn/icons'
import { StatusText } from '@/app/workspace/[workspaceId]/components/resource/components/status-text'

interface EnabledStatusTextProps {
  enabled: boolean
}

/** Whether a document or chunk is searchable: two settled states, told apart by mark, not ink. */
export function EnabledStatusText({ enabled }: EnabledStatusTextProps) {
  return (
    <StatusText tone='settled' icon={enabled ? Circle : Ban}>
      {enabled ? 'Enabled' : 'Disabled'}
    </StatusText>
  )
}
