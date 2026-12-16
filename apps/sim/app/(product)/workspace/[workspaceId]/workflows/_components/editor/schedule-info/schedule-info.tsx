'use client'

import { Button } from '@sim/emcn/button'
import { FailureNotice, StatusText } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import { useSubBlockStore, useWorkflowScope } from '@/app/(product)/_lib/data/workflow-editor'
import {
  describeScheduleDisable,
  MAX_CONSECUTIVE_FAILURES,
  parseCronToHumanReadable,
  useRedeployWorkflowSchedule,
  useScheduleQuery,
} from '@/app/(product)/_lib/data/workflow-editor/uploads'
import {
  calendarDayFormatter,
  formatCalendarDate,
  formatClockTime,
} from '@/app/(product)/_lib/shared/time'
import styles from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/schedule-info/schedule-info.module.css'

interface ScheduleInfoProps {
  blockId: string
  isPreview?: boolean
}

/** The next run as a date and clock time in the schedule's own zone, falling back to UTC. */
function formatNextRun(instantMs: number, timeZone: string): string {
  try {
    const day = calendarDayFormatter(timeZone)(new Date(instantMs))
    return `${formatCalendarDate(day)}, ${formatClockTime(instantMs, timeZone)}`
  } catch {
    const day = calendarDayFormatter('UTC')(new Date(instantMs))
    return `${formatCalendarDate(day)}, ${formatClockTime(instantMs)}`
  }
}

/**
 * A schedule trigger's status: its cadence and next run while active, a failure count while it
 * keeps failing, and a redeploy once Sim turned it off, with the reason. Deploying creates and
 * removes the schedule; this only reads it.
 */
export function ScheduleInfo({ blockId, isPreview = false }: ScheduleInfoProps) {
  const { workflowId } = useWorkflowScope()
  const scheduleTimezone = useSubBlockStore((state) => state.getValue(blockId, 'timezone'))
  const scheduleQuery = useScheduleQuery(workflowId ?? undefined, blockId, {
    enabled: !isPreview,
  })
  const { data: schedule, isLoading } = scheduleQuery
  const redeploy = useRedeployWorkflowSchedule()

  if (!schedule && scheduleQuery.isError)
    return (
      <FailureNotice
        message={getErrorMessage(scheduleQuery.error, 'Failed to load schedule status')}
        retrying={scheduleQuery.isFetching}
        onRetry={() => void scheduleQuery.refetch()}
      />
    )

  if (!schedule || isLoading) return null

  const timezone =
    (typeof scheduleTimezone === 'string' && scheduleTimezone) || schedule.timezone || 'UTC'
  const failedCount = schedule.failedCount || 0
  const isDisabled = schedule.status === 'disabled'
  const disabledReason = schedule.disabledReason ?? null
  const exhausted =
    isDisabled && (disabledReason !== null || failedCount >= MAX_CONSECUTIVE_FAILURES)
  const nextRunMs = schedule.nextRunAt ? new Date(schedule.nextRunAt).getTime() : null
  const cadence = schedule.cronExpression
    ? parseCronToHumanReadable(schedule.cronExpression, timezone)
    : null

  function handleRedeploy() {
    if (isPreview || !workflowId || redeploy.isPending) return
    redeploy.mutate({ workflowId, blockId })
  }

  return (
    <div className={styles.scheduleInfo}>
      {exhausted ? (
        <div className={styles.status}>
          <div className={styles.statusRow}>
            <StatusText label='Disabled' intent='warning' />
            <Button
              size='sm'
              disabled={isPreview || !workflowId || redeploy.isPending}
              onClick={handleRedeploy}
            >
              {redeploy.isPending ? 'Redeploying…' : 'Redeploy'}
            </Button>
          </div>
          <p className={styles.detail} data-type='T052'>
            {disabledReason
              ? describeScheduleDisable(disabledReason)
              : `Turned off by Sim after ${MAX_CONSECUTIVE_FAILURES} consecutive failures.`}
          </p>
          {redeploy.isError && (
            <FailureNotice
              message='Failed to redeploy'
              retrying={redeploy.isPending}
              onRetry={handleRedeploy}
            />
          )}
        </div>
      ) : (
        failedCount > 0 && (
          <div className={styles.statusRow}>
            <StatusText label={`${failedCount} failed`} intent='warning' />
          </div>
        )
      )}
      {!isDisabled && (cadence || nextRunMs !== null) && (
        <p className={styles.detail} data-type='T052'>
          {cadence}
          {cadence && nextRunMs !== null && ' · '}
          {nextRunMs !== null && `Next: ${formatNextRun(nextRunMs, timezone)}`}
        </p>
      )}
    </div>
  )
}
