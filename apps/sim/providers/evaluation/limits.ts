import type { EvaluationQuestions } from '@/providers/evaluation/types'
import { findProviderFromModel } from '@/providers/models'
import type { ProviderId } from '@/providers/types'

/** What a vendor's decisions API refuses in one request beyond the shared questions schema. */
export interface DecisionLimits {
  maxQuestions: number
  minChoiceOptions: number
}

export const GEMINI_DECISION_LIMITS: DecisionLimits = { maxQuestions: 1000, minChoiceOptions: 2 }
export const OPENAI_DECISION_LIMITS: DecisionLimits = { maxQuestions: 400, minChoiceOptions: 2 }

const LIMITS_BY_PROVIDER: Partial<Record<ProviderId, DecisionLimits>> = {
  google: GEMINI_DECISION_LIMITS,
  vertex: GEMINI_DECISION_LIMITS,
  openai: OPENAI_DECISION_LIMITS,
}

function vendorLimits(model: string): DecisionLimits | undefined {
  const provider = findProviderFromModel(model)
  return provider ? LIMITS_BY_PROVIDER[provider] : undefined
}

/** Each limit of the model's vendor the questions break; none for a vendor without extra limits. */
export function findDecisionLimitProblems(
  model: string,
  questions: EvaluationQuestions,
  limits = vendorLimits(model)
): string[] {
  if (!limits) return []
  const asked = Object.values(questions)
  const problems: string[] = []
  if (asked.length > limits.maxQuestions) {
    problems.push(`${model} accepts up to ${limits.maxQuestions} questions per request`)
  }
  if (
    asked.some(
      ({ type, criteria }) =>
        type === 'choice' && Object.keys(criteria).length < limits.minChoiceOptions
    )
  ) {
    problems.push(`${model} Choice questions need at least ${limits.minChoiceOptions} options`)
  }
  return problems
}
