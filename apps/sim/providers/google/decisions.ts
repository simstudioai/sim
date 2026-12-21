import { z } from 'zod'
import type { EvaluationAdapter } from '@/providers/evaluation/execute'
import { GEMINI_DECISION_LIMITS } from '@/providers/evaluation/limits'
import {
  answersSchema,
  assertDecisionLimits,
  toEvaluationText,
} from '@/providers/evaluation/schema'
import type { EvaluationQuestion } from '@/providers/evaluation/types'

const responseSchema = z.object({
  answers: answersSchema,
  usage: z.object({
    total_input_tokens: z.number().int().nonnegative(),
    total_output_tokens: z.number().int().nonnegative(),
  }),
})

/** Vertex AI reports a blocked input as a success with a reason and no answers. */
const blockedSchema = z.object({ prompt_feedback: z.object({ block_reason: z.string() }) })

function toGeminiQuestion(question: EvaluationQuestion) {
  const instructions = toEvaluationText(question.instructions)
  switch (question.type) {
    case 'choice':
      return {
        type: question.type,
        instructions,
        criteria: Object.fromEntries(
          Object.entries(question.criteria).map(([option, description]) => [
            option,
            description === null ? '' : toEvaluationText(description),
          ])
        ),
      }
    case 'score':
      return {
        type: question.type,
        instructions,
        criteria: question.criteria.map(toEvaluationText),
      }
    case 'noul': {
      const { true: yes, false: no } = question.criteria ?? {}
      if (yes === undefined && no === undefined) return { type: question.type, instructions }
      return {
        type: question.type,
        instructions,
        criteria: {
          ...(yes !== undefined && { true_description: toEvaluationText(yes) }),
          ...(no !== undefined && { false_description: toEvaluationText(no) }),
        },
      }
    }
  }
}

/** The request and answers Gemini Decisions share on every Google endpoint. */
export const geminiDecisionsFormat: Pick<EvaluationAdapter, 'buildBody' | 'parseResponse'> = {
  buildBody: (call) => {
    assertDecisionLimits(call, GEMINI_DECISION_LIMITS)
    const { model, state, questions, media } = call
    return {
      model,
      input:
        media.length === 0
          ? toEvaluationText(state)
          : [
              { type: 'text', text: toEvaluationText(state) },
              ...media.map(({ type, data, mimeType }) => ({ type, data, mime_type: mimeType })),
            ],
      questions: Object.fromEntries(
        Object.entries(questions).map(([id, question]) => [id, toGeminiQuestion(question)])
      ),
    }
  },
  parseResponse: (response) => {
    const blocked = blockedSchema.safeParse(response)
    if (blocked.success) {
      throw new Error(
        `Google blocked the evaluation input (${blocked.data.prompt_feedback.block_reason})`
      )
    }
    const result = responseSchema.safeParse(response)
    if (!result.success) throw new Error('Google returned an invalid evaluation response')
    const { answers, usage } = result.data
    return {
      answers,
      usage: { input: usage.total_input_tokens, output: usage.total_output_tokens },
    }
  },
}

/** Gemini Decisions API: https://ai.google.dev/gemini-api/docs/decisions-api */
export const geminiDecisionsAdapter: EvaluationAdapter = {
  ...geminiDecisionsFormat,
  vendor: 'Google',
  url: 'https://generativelanguage.googleapis.com/v1beta/decisions',
  headers: (apiKey) => ({ 'x-goog-api-key': apiKey }),
}
