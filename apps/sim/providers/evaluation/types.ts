type EvaluationJsonValue =
  | string
  | number
  | boolean
  | null
  | EvaluationJsonValue[]
  | { [key: string]: EvaluationJsonValue }

export type EvaluationContent =
  | string
  | EvaluationJsonValue[]
  | { [key: string]: EvaluationJsonValue }

export type EvaluationQuestion =
  | {
      type: 'choice'
      instructions: EvaluationContent
      criteria: Record<string, EvaluationContent | null>
    }
  | { type: 'score'; instructions: EvaluationContent; criteria: EvaluationContent[] }
  | {
      type: 'noul'
      instructions: EvaluationContent
      criteria?: { true?: EvaluationContent; false?: EvaluationContent }
    }

interface ChoiceAnswer {
  type: 'choice'
  choice: string
  probabilities: Record<string, number>
  confidence: number
}

interface ScoreAnswer {
  type: 'score'
  score: number
  legend: Record<string, EvaluationContent>
  probabilities: Record<string, number>
  confidence: number
}

/**
 * The probability that the answer is yes. Vendors disagree on a separate confidence for yes/no
 * questions, so none is exposed.
 */
interface NoulAnswer {
  type: 'noul'
  noul: number
}

export type EvaluationAnswer = ChoiceAnswer | ScoreAnswer | NoulAnswer

/** A question the vendor declined; the request's other questions still carry answers. */
export interface RefusedAnswer {
  type: 'refusal'
}

export type EvaluationQuestions = Record<string, EvaluationQuestion>
export type EvaluationAnswers = Record<string, EvaluationAnswer | RefusedAnswer>

/** A file's bytes, read from Sim storage, that a decision model evaluates beside the state. */
export interface EvaluationMedia {
  type: 'image' | 'document'
  mimeType: string
  /** Base64 bytes. */
  data: string
}

/** A parsed evaluation, ready for a vendor adapter to translate. */
export interface EvaluationCall {
  model: string
  state: EvaluationContent
  questions: EvaluationQuestions
  /** Empty unless the model reads files. */
  media: EvaluationMedia[]
}
