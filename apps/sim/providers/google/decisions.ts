import { z } from 'zod'
import type { EvaluationAdapter } from '@/providers/evaluation/execute'
import { GEMINI_DECISION_LIMITS } from '@/providers/evaluation/limits'
import {
  answersSchema,
  assertDecisionLimits,
  toEvaluationText,
} from '@/providers/evaluation/schema'
import type { EvaluationContent, EvaluationQuestion } from '@/providers/evaluation/types'

const QUESTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
/** 1 to 128 characters: ordinary spaces inside only, and no control, format, or separator characters. */
const OPTION_PATTERN = /^(?! )(?:[^\p{Cc}\p{Cf}\p{Z}]| ){1,128}(?<! )$/u

const responseSchema = z.object({
  answers: answersSchema,
  usage: z.object({
    total_input_tokens: z.number().int().nonnegative(),
    total_output_tokens: z.number().int().nonnegative(),
  }),
})

/** Vertex AI reports a blocked input as a success with a reason and no answers. */
const blockedSchema = z.object({ prompt_feedback: z.object({ block_reason: z.string() }) })

function isBlank(content: EvaluationContent): boolean {
  return toEvaluationText(content).trim() === ''
}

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
    const { model, state, questions } = call
    if (Object.keys(questions).some((id) => !QUESTION_ID_PATTERN.test(id))) {
      throw new Error(
        `${model} question IDs must be 1–64 letters, numbers, underscores, or hyphens`
      )
    }
    for (const question of Object.values(questions)) {
      if (isBlank(question.instructions)) {
        throw new Error(`${model} questions need instructions`)
      }
      if (
        question.type === 'choice' &&
        Object.keys(question.criteria).some((option) => !OPTION_PATTERN.test(option))
      ) {
        throw new Error(
          `${model} Choice options must be 1–128 visible characters with no leading or trailing spaces`
        )
      }
      if (question.type === 'score' && question.criteria.some(isBlank)) {
        throw new Error(`${model} Score levels cannot be empty`)
      }
    }
    return {
      model,
      input: toEvaluationText(state),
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
