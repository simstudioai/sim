import { isPlainRecord } from '@sim/utils/object'
import {
  DEFAULT_MIN_PROBABILITY,
  type TypedEvaluatorMetric,
} from '@/lib/workflows/evaluator-metrics'

/**
 * The parts of a metric a model reads, after resolved secrets are replaced by their references.
 * Messages name a metric by this name, so a secret in the name stays out of them.
 */
export interface ProjectedMetric {
  name: string
  description?: string
  range?: { min?: unknown; max?: unknown }
  levels?: string[]
  labels?: string[]
}

/** One named metric, as the Evaluator scores it. */
export interface MetricPlan {
  /** Where the metric is published: `<evaluator.KEY>` and `results.KEY`. */
  key: string
  projected: ProjectedMetric
  /** `null` for an untyped range metric, which keeps the behaviour saved workflows rely on. */
  typed: TypedEvaluatorMetric | null
}

/** `results.<metric>`: everything known about one metric's answer. */
export interface MetricResult {
  score?: number
  label?: string
  passed?: boolean
  confidence?: number
  probabilities?: Record<string, number>
  reason?: string
}

/** Reads a projected metric back as the shape the model was shown. */
export function toProjectedMetric(value: Record<string, unknown>, name: string): ProjectedMetric {
  const strings = (list: unknown) =>
    Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : []
  return {
    name,
    description: typeof value.description === 'string' ? value.description : undefined,
    range: isPlainRecord(value.range) ? value.range : undefined,
    levels: strings(value.levels),
    labels: strings(value.labels),
  }
}

/**
 * Whether a score reached its passing level. A decision model's score is the expected level, so it
 * passes as a pass/fail answer would: when the levels at or above the passing one are more likely
 * than not.
 */
function passesLevel({ score = 0, probabilities }: MetricResult, minScore: number): boolean {
  if (!probabilities || Object.keys(probabilities).length === 0) return score >= minScore
  const passing = Object.entries(probabilities)
    .filter(([level]) => Number(level) >= minScore)
    .reduce((sum, [, probability]) => sum + probability, 0)
  return passing >= DEFAULT_MIN_PROBABILITY
}

/** Adds whether a typed metric passed its rule; a metric with no rule reports no `passed`. */
export function judge(typed: TypedEvaluatorMetric | null, result: MetricResult): MetricResult {
  if (!typed) return result
  switch (typed.type) {
    case 'score':
      return typed.minScore === undefined || result.score === undefined
        ? result
        : { ...result, passed: passesLevel(result, typed.minScore) }
    case 'passfail':
      return result.score === undefined
        ? result
        : { ...result, passed: result.score >= (typed.minProbability ?? DEFAULT_MIN_PROBABILITY) }
    case 'label':
      return typed.passLabels?.length && result.label !== undefined
        ? { ...result, passed: typed.passLabels.includes(result.label) }
        : result
  }
}
