import { createLogger } from '@sim/logger'
import { isPlainRecord } from '@sim/utils/object'
import { EVALUATOR } from '@/executor/constants'
import { judge, type MetricPlan, type MetricResult } from '@/executor/handlers/evaluator/metrics'
import { parseJSON } from '@/executor/utils/json'
import type { ProviderRequest } from '@/providers/types'

const logger = createLogger('EvaluatorChat')

const LEGACY_INSTRUCTION =
  'Return a JSON object with each metric name as a key and a numeric score as the value. No explanations, only scores.'
const TYPED_INSTRUCTION =
  'Return a JSON object with each metric name as a key and its answer as the value, as the response schema describes. No explanations.'
const REASONS_INSTRUCTION =
  'Return a JSON object with each metric name as a key and, as the value, an object with the answer in "value" and a one-sentence reason for it in "reason".'

/** The line a metric adds to the prompt; an untyped metric without a range adds none. */
function describeMetric({ projected, typed }: MetricPlan): string | null {
  const description = projected.description || ''
  if (!typed) {
    return projected.range
      ? `"${projected.name}" (${projected.range.min}-${projected.range.max}): ${description}`
      : null
  }
  switch (typed.type) {
    case 'score': {
      const levels = (projected.levels ?? []).map((level, index) => `${index + 1} = ${level}`)
      return `"${projected.name}" (a level from 1 to ${typed.levels.length}, where ${levels.join('; ')}): ${description}`
    }
    case 'passfail':
      return `"${projected.name}" (true if it passes, false if it does not): ${description}`
    case 'label': {
      const labels = (projected.labels ?? []).map((label) => `"${label}"`).join(', ')
      return `"${projected.name}" (one of ${labels}): ${description}`
    }
  }
}

function answerSchema({ projected, typed }: MetricPlan): Record<string, unknown> {
  if (!typed) return { type: 'number' }
  switch (typed.type) {
    case 'score':
      return { type: 'integer', enum: typed.levels.map((_, index) => index + 1) }
    case 'passfail':
      return { type: 'boolean' }
    case 'label':
      return { type: 'string', enum: projected.labels }
  }
}

/**
 * The system prompt and response schema for a chat model. With only untyped metrics, no reference
 * and no reasons, both are exactly what saved workflows have always sent.
 */
export function buildChatEvaluation(
  plans: MetricPlan[],
  content: string,
  reference: string,
  reasons: boolean
): { systemPrompt: string; responseFormat: NonNullable<ProviderRequest['responseFormat']> } {
  const metricDescriptions = plans
    .map(describeMetric)
    .filter((line) => line !== null)
    .join('\n')
  const instruction = reasons
    ? REASONS_INSTRUCTION
    : plans.some((plan) => plan.typed)
      ? TYPED_INSTRUCTION
      : LEGACY_INSTRUCTION
  // Kept line for line, whitespace included, so untyped metrics send the prompt they always have.
  const systemPrompt = [
    'You are an evaluation agent. Analyze this content against the metrics and provide scores.',
    '      ',
    '    Metrics:',
    `    ${metricDescriptions}`,
    '',
    '    Content:',
    `    ${content}`,
    ...(reference
      ? ['', '    Reference (the expected answer to compare against):', `    ${reference}`]
      : []),
    '',
    `    ${instruction}`,
  ].join('\n')

  const properties = Object.fromEntries(
    plans.map((plan) => {
      const answer = answerSchema(plan)
      return [
        plan.projected.name.toLowerCase(),
        reasons
          ? {
              type: 'object',
              properties: { value: answer, reason: { type: 'string' } },
              required: ['value', 'reason'],
              additionalProperties: false,
            }
          : answer,
      ]
    })
  )
  return {
    systemPrompt,
    responseFormat: {
      name: EVALUATOR.RESPONSE_SCHEMA_NAME,
      schema: {
        type: 'object',
        properties,
        required: plans.map((plan) => plan.projected.name.toLowerCase()),
        additionalProperties: false,
      },
      strict: true,
    },
  }
}

/** Pulls the JSON object out of a chat reply; anything unreadable reads as no answers. */
export function parseChatAnswers(responseContent: unknown): Record<string, unknown> {
  if (typeof responseContent !== 'string') return {}
  const text = responseContent.trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  const candidate = start !== -1 && end > start ? text.slice(start, end + 1) : text
  const parsed: unknown = parseJSON(candidate, null)
  return isPlainRecord(parsed) ? parsed : {}
}

/** A metric's answer under its name as sent, then lowercased, then in any case. */
function findAnswer(answers: Record<string, unknown>, name: string): unknown {
  if (answers[name] !== undefined) return answers[name]
  const lower = name.toLowerCase()
  if (answers[lower] !== undefined) return answers[lower]
  const key = Object.keys(answers).find((candidate) => candidate.toLowerCase() === lower)
  return key === undefined ? undefined : answers[key]
}

/**
 * Reads one metric's answer. An untyped metric keeps its old leniency: a missing answer scores 0
 * and anything else goes through `Number`. A typed metric fails the block when its answer is
 * missing or outside what the metric allows.
 */
export function readChatAnswer(
  plan: MetricPlan,
  answers: Record<string, unknown>,
  reasons: boolean,
  model: string
): MetricResult {
  const answer = findAnswer(answers, plan.projected.name)
  const value = reasons && isPlainRecord(answer) ? answer.value : answer
  const reason =
    reasons && isPlainRecord(answer) && typeof answer.reason === 'string'
      ? { reason: answer.reason }
      : {}
  const { typed } = plan

  if (!typed) {
    if (value === undefined) {
      logger.warn('Metric not found in evaluator response', {
        metricNameLength: plan.projected.name.length,
      })
      return { score: 0, ...reason }
    }
    return { score: Number(value), ...reason }
  }

  const refuse = (expected: string): never => {
    throw new Error(
      `${model} gave no valid answer for metric "${plan.projected.name}": expected ${expected}, got ${JSON.stringify(value) ?? 'nothing'}`
    )
  }
  switch (typed.type) {
    case 'score': {
      const max = typed.levels.length
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
        return refuse(`a level from 1 to ${max}`)
      }
      return judge(typed, { score: value, ...reason })
    }
    case 'passfail':
      if (typeof value !== 'boolean') return refuse('true or false')
      return judge(typed, { score: value ? 1 : 0, ...reason })
    case 'label': {
      const index = typeof value === 'string' ? (plan.projected.labels ?? []).indexOf(value) : -1
      if (index === -1) return refuse(`one of the metric's labels`)
      return judge(typed, { label: typed.labels[index], ...reason })
    }
  }
}
