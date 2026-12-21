'use client'

import { Badge, badgeVariants, cn, FieldDivider } from '@sim/emcn'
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
 * Shows a deployed trigger that is off, and why when Sim turned it off. Clicking the badge turns
 * it back on. For a revoked account the fix is the Reconnect in its credential field, which turns
 * the trigger back on itself; the badge stays as the way back when the account was fixed elsewhere.
 */
export function TriggerStatus({ blockId, workflowId, canEdit }: TriggerStatusProps) {
  const { workspaceId } = useWorkflowScope()
  const { isDisabled, disabledReason, reactivate } = useWebhookInfo(
    blockId,
    workflowId,
    workspaceId,
    true
  )

  if (!isDisabled) return null
  const turnOn = canEdit ? reactivate : undefined

  return (
    <>
      <div className='subblock-content flex flex-col gap-1'>
        <div className='flex flex-wrap items-center gap-2'>
          {turnOn ? (
            <button
              type='button'
              aria-label='Disabled. Turn the trigger back on'
              className={cn(
                badgeVariants({ variant: 'amber' }),
                'cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--selection)]'
              )}
              onClick={turnOn}
            >
              <span className='size-1.5 rounded-xs bg-current' />
              disabled
            </button>
          ) : (
            <Badge variant='amber' dot>
              disabled
            </Badge>
          )}
        </div>
        {disabledReason && (
          <p className='text-caption text-[var(--text-tertiary)]'>
            {describeWebhookDisable(disabledReason)}
          </p>
        )}
      </div>
      <FieldDivider subblockMarker />
    </>
  )
}
