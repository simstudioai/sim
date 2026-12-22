import { isRecordLike } from '@sim/utils/object'
import type { OutputFieldDefinition } from '@sim/workflow-types/blocks'
import type { EvaluationAnswer } from '@/providers/evaluation/types'

const ANSWER_FIELDS = {
  choice: {
    choice: { type: 'string' },
    confidence: { type: 'number' },
    probabilities: { type: 'json' },
    type: { type: 'string' },
  },
  score: {
    score: { type: 'number' },
    confidence: { type: 'number' },
    probabilities: { type: 'json' },
    legend: { type: 'json' },
    type: { type: 'string' },
  },
  noul: {
    noul: { type: 'number' },
    type: { type: 'string' },
  },
} satisfies {
  [Type in EvaluationAnswer['type']]: Record<
    keyof Extract<EvaluationAnswer, { type: Type }>,
    OutputFieldDefinition
  >
}

/**
 * Describes answers known from the editor's questions without requiring resolved inputs.
 * Keys containing reference syntax remain accessible through the whole answers object.
 */
export function getEvaluationAnswerOutput(questions: unknown): OutputFieldDefinition | undefined {
  if (typeof questions === 'string') {
    try {
      questions = JSON.parse(questions)
    } catch {
      return undefined
    }
  }
  if (!isRecordLike(questions)) return undefined

  const entries: Array<[string, OutputFieldDefinition]> = []
  for (const [id, question] of Object.entries(questions)) {
    if (!/^[\w-]+$/.test(id) || !isRecordLike(question)) continue
    const { type } = question
    if (type !== 'choice' && type !== 'score' && type !== 'noul') continue
    entries.push([id, { type: 'json', properties: ANSWER_FIELDS[type] }])
  }

  return entries.length > 0 ? { type: 'json', properties: Object.fromEntries(entries) } : undefined
}
