import { z } from 'zod'
import { booleanQueryFlagSchema, workspaceIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import {
  V2_LOG_FOLDER_PATHS_MAX,
  V2_LOG_TRIGGERS_MAX,
  V2_LOG_WORKFLOW_IDS_MAX,
} from '@/lib/api/contracts/v2/logs'
import {
  V2_FALSE_VALUES,
  V2_FOLDER_FILTER_MISS,
  V2_TRUE_VALUES,
  v2DataResponse,
  v2FolderPathInputSchema,
  v2RunWindowBoundSchema,
  v2TimestampSchema,
} from '@/lib/api/contracts/v2/shared'

/**
 * Largest number of time buckets the log stats read will build.
 *
 * The bound is load-bearing, not cosmetic. `segmentCount` reaches
 * `buildLogStats` as the length of two densely materialized arrays — one
 * per workflow, one for the workspace aggregate — so an unbounded value
 * allocates without limit: `1e9` is a genuine 500. The lower bound is the
 * quieter half — `0` does not throw, it makes `segmentMs` `Infinity` and every
 * segment array empty, which serializes as `null` and hands the caller a
 * shaped response with nothing in it. Both were reachable from the query
 * string.
 */
const MAX_STATS_SEGMENT_COUNT = 500

/**
 * Largest number of per-workflow series the log stats read will return.
 *
 * `workflows` carries one entry per workflow that ran in the window, each with
 * `segmentCount` segments, so the response grows with the workspace rather than
 * with anything the caller asked for. Entries past the cap are dropped from
 * `workflows` only — the workspace aggregates are computed from every row first,
 * so the totals stay exact — and the truncation is reported rather than silent.
 */
export const MAX_STATS_WORKFLOWS = 200

/** The default number of buckets. */
const DEFAULT_SEGMENT_COUNT = 72

/**
 * Number of time buckets the window is divided into.
 *
 * Bounded on every side, and the bounds are the point. Unbounded, this value is
 * the length of two densely materialized arrays — one per workflow series, one
 * for the aggregate — so `1e9` allocates two billion-element arrays; `0` divides
 * by zero deriving the bucket width; and a fractional value indexes between
 * buckets. All three were reachable from the query string on the first-party
 * schema this replaces, and each produced a 500 for a well-formed request.
 */
const v2SegmentCountSchema = z.coerce
  .number()
  .int('segmentCount must be a whole number')
  .min(1, 'segmentCount must be at least 1')
  .max(MAX_STATS_SEGMENT_COUNT, `segmentCount cannot exceed ${MAX_STATS_SEGMENT_COUNT}`)
  .optional()
  .default(DEFAULT_SEGMENT_COUNT)
  .describe(
    `Number of equal time buckets to divide the window into, from 1 to ${MAX_STATS_SEGMENT_COUNT}. It is the ceiling on how many buckets a series carries: with \`includeEmpty=true\` exactly this many are returned, otherwise only the buckets holding at least one run. Buckets are never narrower than one minute, so on a short window the series extends past the end of the window rather than being compressed, and the trailing buckets are empty.`
  )

/**
 * Whether buckets with no runs are published.
 *
 * Off by default: five runs on the default 72-bucket window used to answer
 * with 67 zero rows per series, tens of kilobytes that carried no information
 * the totals did not. A caller charting the series can ask for the dense form.
 * `z.stringbool({ case: 'sensitive' })` rather than `z.coerce.boolean()`, which
 * reads `includeEmpty=false` as `true` — see `booleanQueryFlagSchema` in
 * `contracts/primitives.ts`.
 */
const v2IncludeEmptySegmentsSchema = z
  .stringbool({ case: 'sensitive' })
  .optional()
  .default(false)
  .describe(
    'Whether buckets with no runs are included in every series. Off by default, so each series carries only the buckets that hold at least one run; set it to publish exactly `segmentCount` buckets per series, empty ones included. The listed spellings are the whole accepted vocabulary and are case-sensitive; any other value is rejected.'
  )
  .meta({ enum: [...V2_TRUE_VALUES, ...V2_FALSE_VALUES], default: 'false' })

const v2LogSegmentSchema = z
  .object({
    timestamp: v2TimestampSchema.describe('ISO 8601 start of the bucket.'),
    totalExecutions: z.number().describe('Runs that started inside the bucket.'),
    successfulExecutions: z.number().describe('Runs in the bucket that did not error.'),
    avgDurationMs: z
      .number()
      .describe(
        "Mean duration of the bucket's runs in milliseconds, weighted by run count. Zero when no run in the bucket recorded a duration."
      ),
  })
  .meta({
    id: 'V2LogStatsSegment',
    title: 'Log stats bucket',
    description: 'Run counts and mean latency for one time bucket.',
  })

const v2WorkflowLogStatsSchema = z
  .object({
    workflowId: z
      .string()
      .describe(
        'Workflow identifier, or the literal `deleted` for the single series that collects runs whose workflow no longer exists.'
      ),
    workflowName: z.string().describe('Workflow name, or `Deleted Workflow`.'),
    segments: z
      .array(v2LogSegmentSchema)
      .describe(
        'Buckets in time order. Only the buckets with at least one run unless `includeEmpty` was set, in which case every bucket appears, empty ones included.'
      ),
    totalExecutions: z.number().describe('Runs for this workflow across the window.'),
    totalSuccessful: z.number().describe('Runs for this workflow that did not error.'),
    overallSuccessRate: z
      .number()
      .describe(
        'Percentage of runs that did not error, from 0 to 100. 100 when there were no runs.'
      ),
  })
  .meta({
    id: 'V2WorkflowLogStats',
    title: 'Per-workflow log stats',
    description: 'Bucketed run counts and success rate for one workflow.',
  })

export const v2LogStatsSchema = z
  .object({
    workflows: z
      .array(v2WorkflowLogStatsSchema)
      .describe(
        `Per-workflow series, ordered by error rate descending then by name, capped at ${MAX_STATS_WORKFLOWS} entries.`
      ),
    workflowsTruncated: z
      .boolean()
      .describe(
        `Whether \`workflows\` was cut to ${MAX_STATS_WORKFLOWS} entries. The workspace totals and \`aggregateSegments\` are computed from every workflow before the cut, so they stay exact either way.`
      ),
    aggregateSegments: z
      .array(v2LogSegmentSchema)
      .describe(
        'Workspace-wide totals per bucket, in time order. Subject to the same `includeEmpty` rule as each workflow series: empty buckets are omitted unless asked for.'
      ),
    totalRuns: z.number().describe('Runs in the window across the whole workspace.'),
    totalErrors: z.number().describe('Runs in the window that errored.'),
    handledErrorRuns: z
      .number()
      .optional()
      .describe(
        'Runs in the window in which a block errored and was recovered by an error path. Such runs count as successful in every other figure. Present only when `includeHandledErrors=true`.'
      ),
    avgLatency: z
      .number()
      .describe('Mean run duration in milliseconds across the window, weighted by run count.'),
    timeBounds: z
      .object({
        start: v2TimestampSchema.describe('ISO 8601 start of the window.'),
        end: v2TimestampSchema.describe('ISO 8601 end of the window.'),
      })
      .describe(
        'Actual window; supplied bounds are exact. Without `endDate`, the right edge is the later of now and the newest matching run. Without `startDate`, the left edge is the oldest match, or 24 hours before the right edge when no runs match. With no matches or supplied bounds, this is the trailing 24 hours; `endDate` alone uses the preceding 24 hours, while `startDate` alone spans through now.'
      ),
    segmentMs: z
      .number()
      .describe(
        'Bucket width in milliseconds: `max(60000, floor(windowMs / segmentCount))`. The one-minute minimum applies to bucket width, not window width; when it applies, trailing empty buckets extend past `timeBounds.end` instead of compressing the window.'
      ),
  })
  .meta({
    id: 'V2LogStats',
    title: 'Execution log statistics',
    description:
      'Bucketed success rate, error count, and latency for a workspace and each of its workflows.',
  })

export type V2LogStats = z.output<typeof v2LogStatsSchema>

export const v2LogStatsQuerySchema = z
  .object({
    workspaceId: workspaceIdSchema.describe('Workspace whose execution statistics to summarize.'),
    workflowIds: z
      .string()
      .describe(
        `Comma-separated workflow identifiers to include. At most ${V2_LOG_WORKFLOW_IDS_MAX} entries. An empty entry is rejected.`
      )
      .refine((value) => value.split(',').every((entry) => entry.length > 0), {
        error: 'workflowIds must not contain an empty entry',
      })
      .refine((value) => value.split(',').length <= V2_LOG_WORKFLOW_IDS_MAX, {
        error: `workflowIds cannot contain more than ${V2_LOG_WORKFLOW_IDS_MAX} entries`,
      })
      .optional(),
    folderPaths: z
      .string()
      .describe(
        `Comma-separated workflow folder paths, including descendants. Up to ${V2_LOG_FOLDER_PATHS_MAX} paths. ${V2_FOLDER_FILTER_MISS}`
      )
      .optional()
      .transform((value, ctx) => {
        if (value === undefined) return undefined
        const paths = value.split(',')
        if (paths.length === 0 || paths.some((path) => path.length === 0)) {
          ctx.addIssue({ code: 'custom', message: 'folderPaths must contain valid paths' })
          return z.NEVER
        }
        if (paths.length > V2_LOG_FOLDER_PATHS_MAX) {
          ctx.addIssue({
            code: 'custom',
            message: `folderPaths cannot contain more than ${V2_LOG_FOLDER_PATHS_MAX} entries`,
          })
          return z.NEVER
        }
        const normalized: string[] = []
        for (const path of paths) {
          const parsed = v2FolderPathInputSchema.safeParse(path)
          if (!parsed.success) {
            ctx.addIssue({ code: 'custom', message: 'folderPaths must contain valid paths' })
            return z.NEVER
          }
          normalized.push(parsed.data)
        }
        return normalized.join(',')
      }),
    triggers: z
      .string()
      .describe(
        'Comma-separated trigger types to include. An empty entry is rejected. The vocabulary is open, so an unrecognized member selects no runs; the literal `all` disables this filter.'
      )
      .refine((value) => value.split(',').every((entry) => entry.length > 0), {
        error: 'triggers must not contain an empty entry',
      })
      .refine((value) => value.split(',').length <= V2_LOG_TRIGGERS_MAX, {
        error: `triggers cannot contain more than ${V2_LOG_TRIGGERS_MAX} entries`,
      })
      .optional(),
    level: z.enum(['info', 'error']).describe('Severity level to include.').optional(),
    includeHandledErrors: booleanQueryFlagSchema
      .describe(
        'Whether runs with a handled block error are counted as `handledErrorRuns`, and whether `level=error` also selects them. Off by default: counting them scans each run’s stored trace.'
      )
      .optional()
      .default(false),
    startDate: v2RunWindowBoundSchema('startDate').optional(),
    endDate: v2RunWindowBoundSchema('endDate').optional(),
    segmentCount: v2SegmentCountSchema,
    includeEmpty: v2IncludeEmptySegmentsSchema,
  })
  .strict()
  .refine(
    (query) =>
      !query.startDate ||
      !query.endDate ||
      Date.parse(query.startDate) <= Date.parse(query.endDate),
    { error: 'startDate must be before or equal to endDate', path: ['startDate'] }
  )

export const v2GetLogStatsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/logs/stats',
  query: v2LogStatsQuerySchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(v2LogStatsSchema),
  },
})
