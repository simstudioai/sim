import type { EvaluationAnswers, EvaluationQuestions } from '@/providers/evaluation/types'
import type { ProviderResponse } from '@/providers/types'

/** What a Router's model decided: a route id, or `NO_MATCH`. */
export interface RouteDecision {
  chosenRouteId: string
  reasoning: string
  /** Only decision models report one. */
  confidence?: number
}

/** A Choice question takes 255 options, and one of them is `no_match`. */
const MAX_DECISION_ROUTES = 254

/**
 * The routing choice as a typed question for a decision model. Options are numbered because the
 * model reads option names, and route ids mean nothing to it. A route with no description gets no
 * criterion: OpenAI's model routes worse when told a description is missing than when it sees none.
 */
export function buildRouteQuestion(routes: { value: string }[]): EvaluationQuestions {
  if (routes.length > MAX_DECISION_ROUTES) {
    throw new Error(
      `Decision models support up to ${MAX_DECISION_ROUTES} routes; use a chat model for more`
    )
  }
  return {
    route: {
      type: 'choice',
      instructions:
        'Which route fits this context best? Prefer a route that is even partially related. Choose no_match only when the context is unrelated to every route.',
      criteria: {
        ...Object.fromEntries(
          routes.map((route, index) => [optionName(index), route.value || null])
        ),
        no_match: 'The context is unrelated to every route',
      },
    },
  }
}

/** A decision model takes text, an object, or an array; any other resolved value goes as text. */
export function toDecisionState(context: unknown): unknown {
  return typeof context === 'object' && context !== null ? context : String(context ?? '')
}

/** Maps the chosen option back to the route it stands for. */
export function readRouteDecision(
  result: ProviderResponse,
  routes: { id: string }[]
): RouteDecision {
  const answer = (result.answers as EvaluationAnswers | undefined)?.route
  if (answer?.type !== 'choice') throw new Error(`${result.model} declined to choose a route`)
  const route = routes.find((_, index) => optionName(index) === answer.choice)
  return {
    chosenRouteId: route?.id ?? 'NO_MATCH',
    reasoning: '',
    confidence: answer.confidence,
  }
}

function optionName(index: number): string {
  return `route_${index + 1}`
}
