import type { EvaluationContent, EvaluationQuestions } from '@/providers/evaluation/types'
import { findProviderFromModel } from '@/providers/models'
import type { ProviderId } from '@/providers/types'

/** What a vendor's decisions API refuses in one request beyond the shared questions schema. */
export interface DecisionLimits {
  maxQuestions: number
  minChoiceOptions: number
  /** Gemini's stricter rules: ID and option formats, and no blank instructions or levels. */
  strictText?: boolean
}

export const GEMINI_DECISION_LIMITS: DecisionLimits = {
  maxQuestions: 1000,
  minChoiceOptions: 2,
  strictText: true,
}
export const OPENAI_DECISION_LIMITS: DecisionLimits = { maxQuestions: 400, minChoiceOptions: 2 }

const LIMITS_BY_PROVIDER: Partial<Record<ProviderId, DecisionLimits>> = {
  google: GEMINI_DECISION_LIMITS,
  vertex: GEMINI_DECISION_LIMITS,
  openai: OPENAI_DECISION_LIMITS,
}

const QUESTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
/** 1 to 128 characters: ordinary spaces inside only, and no control, format, or separator characters. */
export const OPTION_PATTERN = /^(?! )(?:[^\p{Cc}\p{Cf}\p{Z}]| ){1,128}(?<! )$/u

function isBlank(content: EvaluationContent): boolean {
  return typeof content === 'string' && content.trim() === ''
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
  const entries = Object.entries(questions)
  const asked = entries.map(([, question]) => question)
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
  if (!limits.strictText) return problems
  if (entries.some(([id]) => !QUESTION_ID_PATTERN.test(id))) {
    problems.push(`${model} question IDs must be 1–64 letters, numbers, underscores, or hyphens`)
  }
  if (asked.some((question) => isBlank(question.instructions))) {
    problems.push(`${model} questions need instructions`)
  }
  if (
    asked.some(
      (question) =>
        question.type === 'choice' &&
        Object.keys(question.criteria).some((option) => !OPTION_PATTERN.test(option))
    )
  ) {
    problems.push(
      `${model} Choice options must be 1–128 visible characters with no leading or trailing spaces`
    )
  }
  if (asked.some((question) => question.type === 'score' && question.criteria.some(isBlank))) {
    problems.push(`${model} Score levels cannot be empty`)
  }
  return problems
}
