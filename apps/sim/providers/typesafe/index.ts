import { z } from 'zod'
import { type EvaluationAdapter, executeEvaluation } from '@/providers/evaluation/execute'
import { answersSchema } from '@/providers/evaluation/schema'
import { getProviderDefaultModel, getProviderModels } from '@/providers/models'
import type { ProviderConfig } from '@/providers/types'

const responseSchema = z.object({
  model: z.string(),
  answers: answersSchema,
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
  }),
})

/** Sim's evaluation format is TypeSafe's own, so requests and answers pass through unchanged. */
const jevAdapter: EvaluationAdapter = {
  vendor: 'TypeSafe',
  url: 'https://api.typesafe.ai/v1/systemone',
  headers: (apiKey) => ({ Authorization: `Bearer ${apiKey}` }),
  buildBody: ({ media, ...call }) => {
    if (media.length > 0) throw new Error(`${call.model} reads text and JSON, not files`)
    return call
  },
  parseResponse: (response) => {
    const result = responseSchema.safeParse(response)
    if (!result.success) throw new Error('TypeSafe returned an invalid evaluation response')
    const { model, answers, usage } = result.data
    return {
      model,
      answers,
      usage: { input: usage.input_tokens, output: usage.output_tokens },
    }
  },
}

export const typesafeProvider: ProviderConfig = {
  id: 'typesafe',
  name: 'TypeSafe',
  description: 'Jev native evaluation models',
  version: '1.0.0',
  models: getProviderModels('typesafe'),
  defaultModel: getProviderDefaultModel('typesafe'),

  executeRequest: (request) => executeEvaluation(request, jevAdapter),
}
