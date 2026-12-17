import { z } from 'zod'
import type {
  EvaluationAnswer,
  EvaluationAnswers,
  EvaluationCall,
  EvaluationContent,
  EvaluationQuestion,
  EvaluationQuestions,
} from '@/providers/evaluation/types'

const contentSchema: z.ZodType<EvaluationContent> = z.union([
  z.string(),
  z.array(z.json()),
  z.record(z.string(), z.json()),
])

const questionSchema: z.ZodType<EvaluationQuestion> = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('choice'),
    instructions: contentSchema,
    criteria: z
      .record(z.string(), contentSchema.nullable())
      .refine(
        (criteria) => Object.keys(criteria).length >= 1 && Object.keys(criteria).length <= 255,
        'Choice criteria must contain between 1 and 255 options'
      ),
  }),
  z.object({
    type: z.literal('score'),
    instructions: contentSchema,
    criteria: z.array(contentSchema).min(2).max(10),
  }),
  z.object({
    type: z.literal('noul'),
    instructions: contentSchema,
    criteria: z
      .object({ true: contentSchema.optional(), false: contentSchema.optional() })
      .strict()
      .optional(),
  }),
])

const questionsSchema = z
  .record(z.string(), questionSchema)
  .refine((questions) => Object.keys(questions).length > 0, 'Provide at least one question')

export const probabilitySchema = z.number().min(0).max(1)
const probabilitiesSchema = z.record(z.string(), probabilitySchema)

/** Answers keyed by question ID, the shape TypeSafe and Gemini both return. */
export const answersSchema: z.ZodType<Record<string, EvaluationAnswer>> = z.record(
  z.string(),
  z.discriminatedUnion('type', [
    z.object({
      type: z.literal('choice'),
      choice: z.string(),
      probabilities: probabilitiesSchema,
      confidence: probabilitySchema,
    }),
    z.object({
      type: z.literal('score'),
      score: z.number(),
      legend: z.record(z.string(), contentSchema),
      probabilities: probabilitiesSchema,
      confidence: probabilitySchema,
    }),
    z.object({ type: z.literal('noul'), noul: probabilitySchema }),
  ])
)

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    throw new Error('Evaluation questions must be valid JSON')
  }
}

export function parseEvaluationInput(input: { state: unknown; questions: unknown }): {
  state: EvaluationContent
  questions: EvaluationQuestions
} {
  const questions = questionsSchema.safeParse(parseJson(input.questions))
  if (!questions.success) {
    throw new Error(
      'Invalid evaluation questions: provide typed questions with instructions, 1–255 Choice options, 2–10 Score levels, or optional true/false Noul criteria'
    )
  }
  const state = contentSchema.safeParse(input.state)
  if (!state.success) throw new Error('Evaluation state must be text, a JSON object, or an array')
  return { state: state.data, questions: questions.data }
}

/** Text form of a state, instruction, or criterion for vendors that read only text there. */
export function toEvaluationText(content: EvaluationContent): string {
  return typeof content === 'string' ? content : JSON.stringify(content)
}

/** Refuses a request that Gemini and OpenAI would reject or decline, naming the limit it breaks. */
export function assertDecisionLimits(
  { model, state, questions }: EvaluationCall,
  maxQuestions: number
): void {
  if (state === '') throw new Error(`${model} requires a non-empty evaluation state`)
  const asked = Object.values(questions)
  if (asked.length > maxQuestions) {
    throw new Error(`${model} accepts up to ${maxQuestions} questions per request`)
  }
  if (asked.some(({ type, criteria }) => type === 'choice' && Object.keys(criteria).length < 2)) {
    throw new Error(`${model} Choice questions need at least 2 options`)
  }
}

/** Checks that the vendor answered exactly what was asked, and returns answers in question order. */
export function matchEvaluationAnswers(
  vendor: string,
  answers: EvaluationAnswers,
  questions: EvaluationQuestions
): EvaluationAnswers {
  const entries = Object.entries(questions)
  if (
    Object.keys(answers).length !== entries.length ||
    entries.some(
      ([id, question]) =>
        !Object.hasOwn(answers, id) ||
        (answers[id].type !== question.type && answers[id].type !== 'refusal')
    )
  ) {
    throw new Error(
      `${vendor} returned answers that do not match the requested question IDs and types`
    )
  }
  for (const [id, question] of entries) {
    const answer = answers[id]
    if (
      question.type === 'choice' &&
      answer.type === 'choice' &&
      !Object.hasOwn(question.criteria, answer.choice)
    ) {
      throw new Error(`${vendor} returned a Choice answer outside the requested options`)
    }
  }
  return Object.fromEntries(entries.map(([id]) => [id, answers[id]]))
}
