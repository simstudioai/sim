/**
 * Every reason Sim turns a schedule off on its own, stored in
 * `workflow_schedule.disabled_reason` when it does.
 */
export const SCHEDULE_DISABLE_REASONS = [
  'consecutive_failures',
  'authentication_error',
  'authorization_error',
  'workflow_not_found',
  'invalid_schedule',
  'paid_plan_required',
] as const

export type ScheduleDisableReason = (typeof SCHEDULE_DISABLE_REASONS)[number]

/**
 * User-facing sentence for each reason. Fixed copy rather than the underlying
 * error string: the threshold paths carry arbitrary workflow-execution errors
 * that can contain credentials or customer data.
 */
export const SCHEDULE_DISABLE_REASON_COPY: Record<ScheduleDisableReason, string> = {
  consecutive_failures: 'It failed too many times in a row.',
  authentication_error: 'The run could not be authenticated.',
  authorization_error: 'The run was not authorized.',
  workflow_not_found: 'The workflow could not be found.',
  invalid_schedule: 'The schedule is no longer valid.',
  paid_plan_required:
    "It uses Sim's hosted models or tools, which need a paid plan (Fal.ai image, video and audio also need the trial to have ended). Upgrade or start your paid plan under Settings > Billing, or add your own API key under Settings > BYOK where the block supports one, then turn the schedule back on.",
}

/** Full sentence shown wherever a schedule Sim turned off is displayed. */
export function describeScheduleDisable(reason: ScheduleDisableReason): string {
  return `Turned off by Sim. ${SCHEDULE_DISABLE_REASON_COPY[reason]}`
}

/**
 * Reads a stored reason back from a schedule row. Null unless the row is
 * disabled and the value is a known reason, so a stale value on a row turned
 * back on elsewhere, or a value this build does not know, never surfaces.
 */
export function readScheduleDisableReason(
  status: string,
  value: string | null
): ScheduleDisableReason | null {
  if (status !== 'disabled' || value === null) return null
  return SCHEDULE_DISABLE_REASONS.find((reason) => reason === value) ?? null
}
