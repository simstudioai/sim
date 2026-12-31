import { isPlainRecord } from '@sim/utils/object'
import { z } from 'zod'
import { OPTION_PATTERN } from '@/providers/evaluation/limits'

/**
 * The Evaluator's own outputs. A metric is published at `<evaluator.<name lowercased>>`, so a
 * metric with one of these names would hide the output it shares a path with.
 */
const EVALUATOR_RESERVED_METRIC_NAMES: readonly string[] = [
  'content',
  'model',
  'tokens',
  'cost',
  'passed',
  'results',
]

export const SCORE_LEVEL_LIMITS = { min: 2, max: 10 } as const
export const LABEL_LIMITS = { min: 2, max: 255 } as const
/** A pass/fail metric passes at this probability unless it sets its own. */
export const DEFAULT_MIN_PROBABILITY = 0.5

const nonBlank = (what: string) =>
  z.string().refine((value) => value.trim() !== '', `${what} cannot be empty`)

const baseFields = {
  id: z.string().optional(),
  name: nonBlank('The metric name')
    .refine((value) => value === value.trim(), 'The metric name cannot start or end with a space')
    .describe(
      'Output name: the result is read at <evaluator.NAME_LOWERCASED>. Must not be content, model, tokens, cost, passed or results, or repeat another metric name in any case.'
    ),
  description: z
    .string()
    .optional()
    .describe('What the metric measures; the model reads it as the question to answer.'),
}

const scoreMetricSchema = z
  .object({
    ...baseFields,
    type: z.literal('score'),
    levels: z
      .array(nonBlank('A score level'))
      .min(SCORE_LEVEL_LIMITS.min, `A score metric needs at least ${SCORE_LEVEL_LIMITS.min} levels`)
      .max(
        SCORE_LEVEL_LIMITS.max,
        `A score metric can have at most ${SCORE_LEVEL_LIMITS.max} levels`
      )
      .describe(
        'What each level means, lowest first. The score is the level number, from 1 to the number of levels.'
      ),
    minScore: z
      .number()
      .int('The passing level must be a whole level number')
      .min(1, 'The passing level must be at least 1')
      .optional()
      .describe('Lowest level number that passes. Omit to report the score without a pass.'),
  })
  .refine((metric) => metric.minScore === undefined || metric.minScore <= metric.levels.length, {
    message: 'The passing level must be one of the levels',
    path: ['minScore'],
  })

const passFailMetricSchema = z.object({
  ...baseFields,
  type: z.literal('passfail'),
  minProbability: z
    .number()
    .min(0, 'The passing probability must be from 0 to 1')
    .max(1, 'The passing probability must be from 0 to 1')
    .optional()
    .describe(
      `Probability of a pass needed to pass, from 0 to 1 (default ${DEFAULT_MIN_PROBABILITY}). Chat models answer true or false, scored 1 or 0.`
    ),
})

/** A label is a decision model's Choice option, so it follows that option's rule. */
const labelSchema = z
  .string()
  .regex(
    OPTION_PATTERN,
    'A label must be 1–128 visible characters, with no tabs, line breaks, or leading or trailing spaces'
  )

const labelMetricSchema = z
  .object({
    ...baseFields,
    type: z.literal('label'),
    labels: z
      .array(labelSchema)
      .min(LABEL_LIMITS.min, `A label metric needs at least ${LABEL_LIMITS.min} labels`)
      .max(LABEL_LIMITS.max, `A label metric can have at most ${LABEL_LIMITS.max} labels`)
      .refine((labels) => new Set(labels).size === labels.length, 'Labels must be unique')
      .describe('The labels the model picks one of.'),
    passLabels: z
      .array(z.string())
      .optional()
      .describe('Labels that pass. Omit to report the label without a pass.'),
  })
  .refine((metric) => (metric.passLabels ?? []).every((label) => metric.labels.includes(label)), {
    message: 'Every passing label must be one of the labels',
    path: ['passLabels'],
  })

const typedMetricSchema = z.discriminatedUnion('type', [
  scoreMetricSchema,
  passFailMetricSchema,
  labelMetricSchema,
])

export type TypedEvaluatorMetric = z.infer<typeof typedMetricSchema>

const rangeMetricSchema = z
  .object({
    ...baseFields,
    range: z.object({ min: z.number(), max: z.number() }),
  })
  .describe(
    'Untyped metric scored as a plain number between range.min and range.max. The range is a hint, not enforced, and a missing answer scores 0. Kept for saved workflows; give new metrics a type.'
  )

/**
 * The Evaluator `metrics` value as an authoring contract. A metric's `type` decides its shape:
 * `score` (described levels), `passfail`, or `label`; a metric without one is the legacy range
 * metric saved workflows carry.
 */
export const evaluatorMetricsValueSchema = z
  .array(z.union([scoreMetricSchema, passFailMetricSchema, labelMetricSchema, rangeMetricSchema]))
  .describe(
    'Metrics to evaluate. The block also outputs passed (true when every metric with a passing rule passes) and results.NAME = { score, label, passed, confidence, probabilities, reason }.'
  )

/** Whether a stored metric has a type, which makes it subject to the typed rules. */
export function isTypedMetric(metric: unknown): metric is { type: unknown } {
  return isPlainRecord(metric) && metric.type !== undefined
}

/**
 * Why a metric's name would collide with an Evaluator output or another metric, or null. A
 * collision overwrites the other value at run time, which untyped metrics keep doing for the
 * saved workflows that rely on it.
 */
export function getMetricNameProblem(metrics: readonly unknown[], index: number): string | null {
  const metric = metrics[index]
  if (!isPlainRecord(metric) || typeof metric.name !== 'string') return null
  const key = metric.name.trim().toLowerCase()
  if (key === '') return null
  if (EVALUATOR_RESERVED_METRIC_NAMES.includes(key)) {
    return 'This name is an Evaluator output; choose another metric name'
  }
  const isDuplicate = metrics.some(
    (other, otherIndex) =>
      otherIndex !== index &&
      isPlainRecord(other) &&
      typeof other.name === 'string' &&
      other.name.trim().toLowerCase() === key
  )
  return isDuplicate ? 'Another metric has this name in some letter case' : null
}

/**
 * What is wrong with one metric, empty when nothing is. Untyped metrics are not checked: they
 * run exactly as saved workflows always have.
 */
export function getMetricProblems(metrics: readonly unknown[], index: number): string[] {
  const metric = metrics[index]
  if (!isTypedMetric(metric)) return []
  const parsed = typedMetricSchema.safeParse(metric)
  const problems = parsed.success
    ? []
    : parsed.error.issues.map((issue) =>
        issue.code === 'invalid_union' && issue.path[0] === 'type'
          ? 'The type must be score, passfail, or label'
          : issue.message
      )
  const nameProblem = getMetricNameProblem(metrics, index)
  return nameProblem ? [...problems, nameProblem] : problems
}

/** Every problem in a metrics list, in metric order. */
export function findMetricProblems(
  metrics: readonly unknown[]
): Array<{ index: number; message: string }> {
  return metrics.flatMap((_, index) =>
    getMetricProblems(metrics, index).map((message) => ({ index, message }))
  )
}

/** Whether a stored metric reports a `passed` of its own: a typed metric with a passing rule. */
export function hasPassRule(metric: unknown): boolean {
  if (!isPlainRecord(metric)) return false
  switch (metric.type) {
    case 'passfail':
      return true
    case 'score':
      return typeof metric.minScore === 'number'
    case 'label':
      return Array.isArray(metric.passLabels) && metric.passLabels.length > 0
    default:
      return false
  }
}

/** A range bound as a number; anything else, such as a reference to a secret, reads as NaN. */
export function toRangeBound(value: unknown): number {
  if (typeof value === 'number') return value
  return typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
}

/**
 * Whether a decision model answers the metric as a yes/no probability: a pass/fail metric, or an
 * untyped 0–1 range. Such answers carry no confidence or probabilities.
 */
export function isAskedAsPassFail(metric: unknown): boolean {
  if (!isPlainRecord(metric)) return false
  if (metric.type === 'passfail') return true
  if (metric.type !== undefined || !isPlainRecord(metric.range)) return false
  return toRangeBound(metric.range.min) === 0 && toRangeBound(metric.range.max) === 1
}

/** Reads a typed metric already checked by {@link getMetricProblems}. */
export function readTypedMetric(metric: unknown): TypedEvaluatorMetric {
  return typedMetricSchema.parse(metric)
}

/** The output key a metric is published under, matching how saved workflows reference it. */
export function metricOutputKey(name: string): string {
  return name.toLowerCase()
}
