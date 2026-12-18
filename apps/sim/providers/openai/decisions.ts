import { z } from 'zod'
import type { EvaluationAdapter } from '@/providers/evaluation/execute'
import { OPENAI_DECISION_LIMITS } from '@/providers/evaluation/limits'
import {
  assertDecisionLimits,
  probabilitySchema,
  toEvaluationText,
} from '@/providers/evaluation/schema'
import type {
  EvaluationAnswer,
  EvaluationQuestion,
  RefusedAnswer,
} from '@/providers/evaluation/types'
import { toOpenAIModelUsage } from '@/providers/openai/utils'

/**
 * OpenAI serves decisions from a chat model on a separate endpoint, at a different price. Sim lists
 * them as their own model so that one id always means one kind of request.
 */
const DECISIONS_SUFFIX = /-decisions$/

const name = z.string()
const answerSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('predicate'), name, probability: probabilitySchema }),
  z.object({
    type: z.literal('choice'),
    name,
    choice: z.string(),
    probabilities: z.array(z.object({ value: z.string(), probability: probabilitySchema })),
    confidence: probabilitySchema,
  }),
  z.object({
    type: z.literal('score'),
    name,
    score: z.number(),
    probabilities: z.array(
      z.object({ value: z.number().int(), label: z.string(), probability: probabilitySchema })
    ),
    confidence: probabilitySchema,
  }),
  z.object({ type: z.literal('refusal'), name }),
])

const tokenCount = z.number().int().nonnegative()
const responseSchema = z.object({
  answers: z.array(answerSchema),
  usage: z.object({
    input_tokens: tokenCount,
    input_tokens_details: z
      .object({ cached_tokens: tokenCount.nullish(), cache_write_tokens: tokenCount.nullish() })
      .nullish(),
    output_tokens: tokenCount,
    total_tokens: tokenCount,
  }),
})

/** A predicate has no criteria field, so the definitions of yes and no join its instructions. */
function toPredicateInstructions(question: Extract<EvaluationQuestion, { type: 'noul' }>): string {
  const { true: yes, false: no } = question.criteria ?? {}
  return [
    toEvaluationText(question.instructions),
    yes === undefined ? null : `True means: ${toEvaluationText(yes)}`,
    no === undefined ? null : `False means: ${toEvaluationText(no)}`,
  ]
    .filter((line) => line !== null)
    .join('\n')
}

function toOpenAIQuestion(id: string, question: EvaluationQuestion) {
  switch (question.type) {
    case 'choice':
      return {
        type: 'choice',
        name: id,
        instructions: toEvaluationText(question.instructions),
        choices: Object.entries(question.criteria).map(([value, description]) => ({
          value,
          ...(description !== null && { description: toEvaluationText(description) }),
        })),
      }
    case 'score':
      return {
        type: 'score',
        name: id,
        instructions: toEvaluationText(question.instructions),
        levels: question.criteria.map((level) => ({ label: toEvaluationText(level) })),
      }
    case 'noul':
      return { type: 'predicate', name: id, instructions: toPredicateInstructions(question) }
  }
}

function toProbabilities(
  entries: { value: string | number; probability: number }[]
): Record<string, number> {
  return Object.fromEntries(entries.map(({ value, probability }) => [value, probability]))
}

function toEvaluationAnswer(
  answer: z.infer<typeof answerSchema>
): EvaluationAnswer | RefusedAnswer {
  switch (answer.type) {
    case 'predicate':
      return { type: 'noul', noul: answer.probability }
    case 'choice':
      return {
        type: 'choice',
        choice: answer.choice,
        probabilities: toProbabilities(answer.probabilities),
        confidence: answer.confidence,
      }
    case 'score':
      return {
        type: 'score',
        score: answer.score,
        legend: Object.fromEntries(answer.probabilities.map(({ value, label }) => [value, label])),
        probabilities: toProbabilities(answer.probabilities),
        confidence: answer.confidence,
      }
    case 'refusal':
      return { type: 'refusal' }
  }
}

/** OpenAI Decisions API: https://developers.openai.com/api/docs/guides/decisions */
export const openaiDecisionsAdapter: EvaluationAdapter = {
  vendor: 'OpenAI',
  url: 'https://api.openai.com/v1/decisions',
  headers: (apiKey) => ({ Authorization: `Bearer ${apiKey}` }),
  buildBody: (call) => {
    assertDecisionLimits(call, OPENAI_DECISION_LIMITS)
    const { model, state, questions, media } = call
    return {
      model: model.replace(DECISIONS_SUFFIX, ''),
      input:
        media.length === 0
          ? toEvaluationText(state)
          : [
              {
                role: 'user',
                content: [
                  { type: 'input_text', text: toEvaluationText(state) },
                  ...media.map(({ mimeType, data }) => ({
                    type: 'input_image',
                    image_url: `data:${mimeType};base64,${data}`,
                  })),
                ],
              },
            ],
      questions: Object.entries(questions).map(([id, question]) => toOpenAIQuestion(id, question)),
    }
  },
  parseResponse: (response) => {
    const result = responseSchema.safeParse(response)
    if (!result.success) throw new Error('OpenAI returned an invalid evaluation response')
    const { answers, usage } = result.data
    return {
      answers: Object.fromEntries(
        answers.map((answer) => [answer.name, toEvaluationAnswer(answer)])
      ),
      usage: toOpenAIModelUsage({
        promptTokens: usage.input_tokens,
        completionTokens: usage.output_tokens,
        totalTokens: usage.total_tokens,
        cachedTokens: usage.input_tokens_details?.cached_tokens ?? 0,
        cacheWriteTokens: usage.input_tokens_details?.cache_write_tokens ?? 0,
        reasoningTokens: 0,
      }),
    }
  },
}
