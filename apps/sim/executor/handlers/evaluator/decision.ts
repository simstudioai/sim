import { SCORE_LEVEL_LIMITS, toRangeBound } from '@/lib/workflows/evaluator-metrics'
import { judge, type MetricPlan, type MetricResult } from '@/executor/handlers/evaluator/metrics'
import { toDecisionState } from '@/executor/handlers/router/decision'
import type {
  EvaluationAnswer,
  EvaluationQuestion,
  EvaluationQuestions,
  RefusedAnswer,
} from '@/providers/evaluation/types'

/** A decision score is a probability-weighted level, so rounding can leave it just outside the levels. */
const SCORE_TOLERANCE = 1e-6

/** One metric as a decision model's typed question. */
interface MetricQuestion {
  id: string
  question: EvaluationQuestion
  /** What the lowest score level is worth: the range minimum, or 1 for a typed score. */
  firstLevel?: number
}

function mapKeys(
  probabilities: Record<string, number>,
  toKey: (key: string) => string
): Record<string, number> {
  return Object.fromEntries(Object.entries(probabilities).map(([key, p]) => [toKey(key), p]))
}

/**
 * An untyped range metric as a question, when its range maps onto one cleanly: 0–1 as the
 * probability of a pass, or a whole-number range with 2 to 10 values as score levels.
 */
function rangeQuestion(plan: MetricPlan, instructions: string): Omit<MetricQuestion, 'id'> {
  const low = toRangeBound(plan.projected.range?.min)
  const high = toRangeBound(plan.projected.range?.max)
  if (low === 0 && high === 1) return { question: { type: 'noul', instructions } }
  const count = high - low + 1
  if (
    Number.isInteger(low) &&
    Number.isInteger(high) &&
    count >= SCORE_LEVEL_LIMITS.min &&
    count <= SCORE_LEVEL_LIMITS.max
  ) {
    return {
      question: {
        type: 'score',
        instructions: `${instructions}\nRate from ${low} (lowest) to ${high} (highest).`,
        criteria: Array.from({ length: count }, (_, index) => String(low + index)),
      },
      firstLevel: low,
    }
  }
  throw new Error(
    `Metric "${plan.projected.name}" has a range a decision model cannot score; give it a type (score levels, pass/fail, or label), use 0–1 or a whole-number range with 2 to 10 values (such as 1–5 or 1–10; 0–10 has 11), or choose a chat model`
  )
}

function toQuestion(plan: MetricPlan, index: number): MetricQuestion {
  const { projected, typed } = plan
  const instructions = projected.description?.trim() || projected.name
  const id = `metric_${index + 1}`
  if (!typed) return { id, ...rangeQuestion(plan, instructions) }
  switch (typed.type) {
    case 'score':
      return { id, question: { type: 'score', instructions, criteria: projected.levels ?? [] } }
    case 'passfail':
      return { id, question: { type: 'noul', instructions } }
    case 'label':
      return {
        id,
        question: {
          type: 'choice',
          instructions,
          criteria: Object.fromEntries((projected.labels ?? []).map((label) => [label, null])),
        },
      }
  }
}

/** The Evaluator's metrics as typed questions, and what the model reads them against. */
export function buildDecisionEvaluation(
  plans: MetricPlan[],
  content: unknown,
  reference: string
): { state: unknown; questions: EvaluationQuestions; asked: MetricQuestion[] } {
  if (plans.length === 0) throw new Error('Add at least one named metric to evaluate')
  const asked = plans.map(toQuestion)
  return {
    state: reference ? { content: toDecisionState(content), reference } : toDecisionState(content),
    questions: Object.fromEntries(asked.map(({ id, question }) => [id, question])),
    asked,
  }
}

/** Maps a decision model's answer back onto the metric it was asked for. */
export function readDecisionAnswer(
  plan: MetricPlan,
  asked: MetricQuestion,
  answer: EvaluationAnswer | RefusedAnswer | undefined,
  model: string
): MetricResult {
  if (!answer || answer.type !== asked.question.type) {
    throw new Error(`${model} declined to answer metric "${plan.projected.name}"`)
  }
  switch (answer.type) {
    case 'score': {
      const levels = asked.question.type === 'score' ? asked.question.criteria.length : 0
      if (answer.score < -SCORE_TOLERANCE || answer.score > levels - 1 + SCORE_TOLERANCE) {
        throw new Error(
          `${model} gave no valid answer for metric "${plan.projected.name}": a score outside its ${levels} levels`
        )
      }
      const firstLevel = asked.firstLevel ?? 1
      return judge(plan.typed, {
        score: firstLevel + answer.score,
        confidence: answer.confidence,
        probabilities: mapKeys(answer.probabilities, (level) => String(firstLevel + Number(level))),
      })
    }
    case 'noul':
      return judge(plan.typed, { score: answer.noul })
    case 'choice': {
      const labels = plan.typed?.type === 'label' ? plan.typed.labels : []
      const rawLabel = (projected: string) => {
        const label = labels[(plan.projected.labels ?? []).indexOf(projected)]
        if (label === undefined) {
          throw new Error(
            `${model} gave no valid answer for metric "${plan.projected.name}": a label that is not listed`
          )
        }
        return label
      }
      return judge(plan.typed, {
        label: rawLabel(answer.choice),
        confidence: answer.confidence,
        probabilities: mapKeys(answer.probabilities, rawLabel),
      })
    }
  }
}
