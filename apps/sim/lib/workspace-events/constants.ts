/**
 * Shared constants for the Sim workspace-event trigger.
 *
 * This module is imported from both client code (trigger/block definitions)
 * and server code (the event emitter), so it must stay free of server-only
 * dependencies such as the database client.
 */

import { SCHEDULE_DISABLE_REASONS } from '@/lib/workflows/schedules/disable-reasons'
import { TEST_TRIGGER } from '@/stores/logs/filters/types'

/** Provider string recorded on webhook rows and execution logs for Sim trigger runs. */
export const SIM_TRIGGER_PROVIDER = 'sim'

/**
 * Triggers whose runs raise no workspace event and count toward no rule: a Sim trigger's own runs
 * (loop prevention), and test runs (a dry run or a workflow test), which change nothing beyond
 * their own log.
 */
export const EVENTLESS_EXECUTION_TRIGGERS: readonly string[] = [SIM_TRIGGER_PROVIDER, TEST_TRIGGER]

/** Trigger ID in the trigger registry. Must equal the block type for pure trigger blocks. */
export const SIM_WORKSPACE_EVENT_TRIGGER_ID = 'sim_workspace_event'

/** Events that fire 1:1 with their source occurrence (no rule evaluation, no cooldown). */
const SIM_PLAIN_EVENT_TYPES = [
  'execution_success',
  'execution_error',
  'workflow_deployed',
  'workflow_undeployed',
  'schedule_disabled',
] as const

/** Rule-based events ported from the legacy notification alert rules. */
const SIM_RULE_EVENT_TYPES = [
  'consecutive_failures',
  'failure_rate',
  'latency_threshold',
  'latency_spike',
  'cost_threshold',
  'error_count',
  'no_activity',
] as const

export const SIM_EVENT_TYPES = [...SIM_PLAIN_EVENT_TYPES, ...SIM_RULE_EVENT_TYPES] as const

export type SimRuleEventType = (typeof SIM_RULE_EVENT_TYPES)[number]
export type SimEventType = (typeof SIM_EVENT_TYPES)[number]

/**
 * Plain events that ARE a run completing. These carry the run summary fields
 * (runId, durationMs, cost, finalOutput) at the top level.
 */
const SIM_PLAIN_RUN_EVENT_TYPES = ['execution_success', 'execution_error'] as const

type SimRunBackedRuleEventType = Exclude<SimRuleEventType, 'no_activity'>

/**
 * Rule events tripped by a run completing. The run is evidence for the
 * condition rather than the event itself, so its summary nests under
 * `triggeringRun`. no_activity is excluded — it has no triggering run.
 */
const SIM_RUN_BACKED_RULE_EVENT_TYPES = SIM_RULE_EVENT_TYPES.filter(
  (eventType): eventType is SimRunBackedRuleEventType => eventType !== 'no_activity'
)

/** Events a completed run raises. */
export type SimExecutionEventType =
  | (typeof SIM_PLAIN_RUN_EVENT_TYPES)[number]
  | SimRunBackedRuleEventType

export function isSimRuleEventType(eventType: string): eventType is SimRuleEventType {
  return (SIM_RULE_EVENT_TYPES as readonly string[]).includes(eventType)
}

/**
 * Whether a completed run can raise this event. Deployment and schedule events
 * fire from their own source, and no_activity from the inactivity poller.
 */
export function isSimExecutionEventType(
  eventType: SimEventType
): eventType is SimExecutionEventType {
  return (
    (SIM_PLAIN_RUN_EVENT_TYPES as readonly string[]).includes(eventType) ||
    (SIM_RUN_BACKED_RULE_EVENT_TYPES as readonly string[]).includes(eventType)
  )
}

/** Cooldown between firings of the same rule-based subscription. */
export const SIM_RULE_COOLDOWN_HOURS = 1

/** Minimum executions in the window before rate-based rules can fire. */
export const SIM_MIN_EXECUTIONS_FOR_RATE_RULES = 5

/** Default values for rule configuration subblocks, ported from the legacy alert rules. */
export const SIM_RULE_DEFAULTS = {
  consecutiveFailures: 3,
  failureRatePercent: 50,
  windowHours: 24,
  durationThresholdMs: 30000,
  latencySpikePercent: 100,
  /** 200 credits = $1 (1 credit = $0.005). */
  costThresholdCredits: 200,
  errorCountThreshold: 10,
  inactivityHours: 24,
} as const

/** Maximum serialized size of the finalOutput payload field. */
export const SIM_FINAL_OUTPUT_MAX_BYTES = 64 * 1024

interface SimEventPayloadFieldCondition {
  field: 'eventType'
  value: SimEventType | SimEventType[]
}

interface SimEventPayloadField {
  type: 'string' | 'number' | 'json' | 'boolean'
  description: string
  /** Restricts which event types surface this field in the tag dropdown. */
  condition?: SimEventPayloadFieldCondition
  /** Nested fields for json outputs, surfaced as dotted paths in the tag dropdown. */
  properties?: Record<string, { type: 'string' | 'number' | 'json'; description: string }>
}

/** Run summary fields shared by top-level plain events and the nested triggeringRun. */
const RUN_SUMMARY_FIELDS = {
  runId: {
    type: 'string',
    description: 'The source run ID',
  },
  durationMs: {
    type: 'number',
    description: 'Source run duration in milliseconds',
  },
  cost: {
    type: 'number',
    description: 'Source run cost in credits',
  },
  finalOutput: {
    type: 'json',
    description: 'Final output of the source run (truncated when large)',
  },
} as const

/**
 * Canonical payload shape delivered to Sim trigger workflows.
 *
 * The trigger's declared outputs and the runtime payload builder both derive
 * from this map so the tag dropdown and the actual payload can never drift
 * (enforced by tests on both sides). Conditions narrow the tag dropdown to
 * the fields that are meaningful for the selected event type; the runtime
 * payload always carries every key (null where not applicable).
 */
export const SIM_EVENT_PAYLOAD_FIELDS = {
  event: {
    type: 'string',
    description: 'The workspace event type that fired this trigger',
  },
  timestamp: {
    type: 'string',
    description: 'Event timestamp in ISO format',
  },
  workflowId: {
    type: 'string',
    description: 'The source workflow ID',
  },
  workflowName: {
    type: 'string',
    description: 'The source workflow name',
  },
  runId: {
    ...RUN_SUMMARY_FIELDS.runId,
    condition: { field: 'eventType', value: [...SIM_PLAIN_RUN_EVENT_TYPES] },
  },
  durationMs: {
    ...RUN_SUMMARY_FIELDS.durationMs,
    condition: { field: 'eventType', value: [...SIM_PLAIN_RUN_EVENT_TYPES] },
  },
  cost: {
    ...RUN_SUMMARY_FIELDS.cost,
    condition: { field: 'eventType', value: [...SIM_PLAIN_RUN_EVENT_TYPES] },
  },
  finalOutput: {
    ...RUN_SUMMARY_FIELDS.finalOutput,
    condition: { field: 'eventType', value: [...SIM_PLAIN_RUN_EVENT_TYPES] },
  },
  resumeUrl: {
    type: 'string',
    description:
      'Page where someone with edit access can resume the run, when Sim stopped resuming a paused run on its own',
    condition: { field: 'eventType', value: 'execution_error' },
  },
  triggeringRun: {
    type: 'json',
    description: 'The run that tripped this condition',
    condition: { field: 'eventType', value: [...SIM_RUN_BACKED_RULE_EVENT_TYPES] },
    properties: RUN_SUMMARY_FIELDS,
  },
  version: {
    type: 'number',
    description: 'The deployment version number that was activated',
    condition: { field: 'eventType', value: 'workflow_deployed' },
  },
  schedule: {
    type: 'json',
    description: 'The schedule Sim turned off',
    condition: { field: 'eventType', value: 'schedule_disabled' },
    properties: {
      id: {
        type: 'string',
        description: 'The schedule ID',
      },
      disabledReason: {
        type: 'string',
        description: `Why Sim turned the schedule off: ${SCHEDULE_DISABLE_REASONS.join(', ')}`,
      },
      failedCount: {
        type: 'number',
        description: 'Consecutive failed runs when the schedule was turned off',
      },
      disabledAt: {
        type: 'string',
        description: 'When the schedule was turned off, in ISO format',
      },
    },
  },
} as const satisfies Record<string, SimEventPayloadField>

export type SimEventPayloadFieldKey = keyof typeof SIM_EVENT_PAYLOAD_FIELDS
