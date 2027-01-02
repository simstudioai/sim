import { Badge, Chip } from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'
import { toastError } from '@/lib/api/client/error-toast'
import { formatDayTime } from '@/lib/core/utils/date-display'
import { describeScheduleDisable } from '@/lib/workflows/schedules/disable-reasons'
import { parseCronToHumanReadable } from '@/lib/workflows/schedules/utils'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { useRedeployWorkflowSchedule, useScheduleQuery } from '@/hooks/queries/schedules'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { MAX_CONSECUTIVE_FAILURES } from '@/triggers/constants'

interface ScheduleInfoProps {
  blockId: string
  isPreview?: boolean
}

/**
 * Schedule status display component.
 * Shows the current schedule status, next run time, and last run time.
 * Schedule creation/deletion is handled during workflow deploy/undeploy.
 */
export function ScheduleInfo({ blockId, isPreview = false }: ScheduleInfoProps) {
  const { workflowId } = useWorkflowScope()
  const { hasAdminRole, editPausedReason } = useUserPermissionsContext()

  const scheduleTimezone = useSubBlockStore((state) => state.getValue(blockId, 'timezone')) as
    string | undefined

  const { data: schedule, isLoading } = useScheduleQuery(workflowId ?? undefined, blockId, {
    enabled: !isPreview,
  })

  const redeployMutation = useRedeployWorkflowSchedule()

  const handleRedeploy = () => {
    if (isPreview || !workflowId || redeployMutation.isPending) return
    redeployMutation.mutate(
      { workflowId, blockId },
      { onError: (error) => toastError("Couldn't redeploy schedule", error) }
    )
  }

  if (!schedule || isLoading) {
    return null
  }

  const timezone = scheduleTimezone || schedule?.timezone || 'UTC'
  const failedCount = schedule?.failedCount || 0
  const isDisabled = schedule?.status === 'disabled'
  const disabledReason = schedule?.disabledReason ?? null
  const isAutoDisabled =
    isDisabled && (disabledReason !== null || failedCount >= MAX_CONSECUTIVE_FAILURES)
  const nextRunAt = schedule?.nextRunAt ? new Date(schedule.nextRunAt) : null

  return (
    <div className='space-y-1.5'>
      {/* Status badges */}
      {(failedCount > 0 || isDisabled) && (
        <div className='space-y-1'>
          <div className='flex flex-wrap items-center gap-2'>
            {isAutoDisabled ? (
              <>
                <Badge variant='orange'>Disabled</Badge>
                {hasAdminRole && !isPreview && (
                  <Chip
                    size='sm'
                    leftIcon={RefreshCw}
                    onClick={handleRedeploy}
                    disabled={redeployMutation.isPending || Boolean(editPausedReason)}
                    disabledReason={editPausedReason}
                  >
                    {redeployMutation.isPending ? 'Redeploying…' : 'Redeploy'}
                  </Chip>
                )}
              </>
            ) : failedCount > 0 ? (
              <Badge variant='orange'>{failedCount} failed</Badge>
            ) : null}
          </div>
          {isAutoDisabled && (
            <p className='text-caption text-[var(--text-muted)]'>
              {disabledReason
                ? describeScheduleDisable(disabledReason)
                : `Turned off by Sim after ${MAX_CONSECUTIVE_FAILURES} consecutive failures`}
            </p>
          )}
        </div>
      )}

      {/* Schedule info - only show when active */}
      {!isDisabled && (
        <div className='text-caption text-[var(--text-muted)]'>
          {schedule?.cronExpression && (
            <span>{parseCronToHumanReadable(schedule.cronExpression, timezone)}</span>
          )}
          {nextRunAt && (
            <>
              {schedule?.cronExpression && <span className='mx-1'>·</span>}
              <span>Next: {formatDayTime(nextRunAt, timezone)}</span>
            </>
          )}
        </div>
      )}
    </div>
  )
}
