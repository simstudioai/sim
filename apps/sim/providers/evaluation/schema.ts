import { z } from 'zod'
import { type DecisionLimits, findDecisionLimitProblems } from '@/providers/evaluation/limits'
import type {
  EvaluationAnswer,
  EvaluationAnswers,
  EvaluationCall,
  EvaluationContent,
  EvaluationQuestion,
  EvaluationQuestions,
} from '@/providers/evaluation/types'

const MAX_CHOICE_OPTIONS = 255
const MAX_REPORTED_PROBLEMS = 5

/** The id of the Agent field that holds a decision model's questions. */
export const EVALUATION_QUESTIONS_FIELD = 'evaluationQuestions'

const jsonValueSchema = z.json()

const contentSchema: z.ZodType<EvaluationContent> = z.union(
  [z.string(), z.array(jsonValueSchema), z.record(z.string(), jsonValueSchema)],
  { error: 'Expected text, a JSON array, or a JSON object' }
)

const questionSchema: z.ZodType<EvaluationQuestion> = z.discriminatedUnion(
  'type',
  [
    z.object({
      type: z.literal('choice'),
      instructions: contentSchema,
      criteria: z
        .record(z.string(), contentSchema.nullable())
        .refine(
          (criteria) =>
            Object.keys(criteria).length >= 1 && Object.keys(criteria).length <= MAX_CHOICE_OPTIONS,
          `Choice criteria must contain between 1 and ${MAX_CHOICE_OPTIONS} options`
        )
        .meta({ minProperties: 1, maxProperties: MAX_CHOICE_OPTIONS }),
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
  ],
  { error: 'Expected a question whose type is choice, score, or noul' }
)

/** Questions keyed by ID; its JSON Schema is published to the mothership as the field's value schema. */
export const questionsSchema = z
  .record(z.string(), questionSchema)
  .refine((questions) => Object.keys(questions).length > 0, 'Provide at least one question')
  .meta({ minProperties: 1 })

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

/** The questions, or each way they break the schema, named by where in the questions it is. */
export function parseEvaluationQuestions(
  value: unknown
): { questions: EvaluationQuestions } | { problems: string[] } {
  let questions = value
  if (typeof value === 'string') {
    try {
      questions = JSON.parse(value)
    } catch {
      return { problems: ['Expected valid JSON'] }
    }
  }
  const parsed = questionsSchema.safeParse(questions)
  if (parsed.success) return { questions: parsed.data }
  const problems = parsed.error.issues.map(({ path, message }) =>
    path.length > 0 ? `${path.join('.')}: ${message}` : message
  )
  const unreported = problems.length - MAX_REPORTED_PROBLEMS
  return {
    problems:
      unreported > 0
        ? [...problems.slice(0, MAX_REPORTED_PROBLEMS), `…and ${unreported} more`]
        : problems,
  }
}

export function parseEvaluationInput(input: { state: unknown; questions: unknown }): {
  state: EvaluationContent
  questions: EvaluationQuestions
} {
  const questions = parseEvaluationQuestions(input.questions)
  if ('problems' in questions) {
    throw new Error(`Invalid evaluation questions: ${questions.problems.join('; ')}`)
  }
  const state = contentSchema.safeParse(input.state)
  if (!state.success) throw new Error('Evaluation state must be text, a JSON object, or an array')
  return { state: state.data, questions: questions.questions }
}

/** Text form of a state, instruction, or criterion for vendors that read only text there. */
export function toEvaluationText(content: EvaluationContent): string {
  return typeof content === 'string' ? content : JSON.stringify(content)
}

/** Refuses a request that the vendor would reject or decline, naming the limit it breaks. */
export function assertDecisionLimits(
  { model, state, questions }: EvaluationCall,
  limits: DecisionLimits
): void {
  if (state === '') throw new Error(`${model} requires a non-empty evaluation state`)
  const [problem] = findDecisionLimitProblems(model, questions, limits)
  if (problem) throw new Error(problem)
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
