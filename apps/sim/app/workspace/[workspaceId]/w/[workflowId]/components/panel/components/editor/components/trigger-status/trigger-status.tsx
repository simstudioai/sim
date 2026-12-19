'use client'

import { Badge, FieldDivider } from '@sim/emcn'
import { describeWebhookDisable } from '@/lib/webhooks/polling/disable-reasons'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { useWebhookInfo } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/workflow-block/hooks'

interface TriggerStatusProps {
  blockId: string
  workflowId: string
  /** Whether the viewer may change the workflow; only then is the badge a turn-on control. */
  canEdit: boolean
}

/**
 * Shows a deployed trigger that may not start: one that is off, and why when Sim turned it off,
 * or one its provider never verified. Clicking the disabled badge turns the trigger back on. For a
 * revoked account the fix is the Reconnect in its credential field, which turns the trigger back on
 * itself; the badge stays as the way back when the account was fixed elsewhere.
 */
export function TriggerStatus({ blockId, workflowId, canEdit }: TriggerStatusProps) {
  const { workspaceId } = useWorkflowScope()
  const { isDisabled, disabledReason, unverifiedMessage, reactivate } = useWebhookInfo(
    blockId,
    workflowId,
    workspaceId,
    true
  )

  if (!isDisabled && !unverifiedMessage) return null
  const turnOn = canEdit ? reactivate : undefined
  const message = disabledReason ? describeWebhookDisable(disabledReason) : unverifiedMessage

  return (
    <>
      <div className='subblock-content flex flex-col gap-1'>
        <div className='flex flex-wrap items-center gap-2'>
          {isDisabled ? (
            <Badge variant='amber' dot className={turnOn && 'cursor-pointer'} onClick={turnOn}>
              disabled
            </Badge>
          ) : (
            <Badge variant='red' dot>
              unverified
            </Badge>
          )}
        </div>
        {message && <p className='text-[var(--text-tertiary)] text-caption'>{message}</p>}
      </div>
      <FieldDivider subblockMarker />
    </>
  )
}
