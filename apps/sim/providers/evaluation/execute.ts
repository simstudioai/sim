import { UserFailure } from '@/lib/core/errors/user-failure'
import type { StreamingExecution } from '@/executor/types'
import { LIST_PRICE_POLICY, priceModelUsage } from '@/providers/cost-policy'
import { toEvaluationMedia } from '@/providers/evaluation/files'
import { matchEvaluationAnswers, parseEvaluationInput } from '@/providers/evaluation/schema'
import { postEvaluation } from '@/providers/evaluation/transport'
import type { EvaluationAnswers, EvaluationCall } from '@/providers/evaluation/types'
import type { ModelUsage } from '@/providers/pricing'
import { createSettledAgentEventStream } from '@/providers/stream-events'
import { createStreamingExecution } from '@/providers/streaming-execution'
import type { ProviderRequest, ProviderResponse } from '@/providers/types'

/**
 * One vendor's evaluation API. Sim authors every evaluation as one state and a map of typed
 * questions; an adapter only translates that request and its answers.
 */
export interface EvaluationAdapter {
  /** Vendor name used in error messages. */
  vendor: string
  url: string
  headers: (apiKey: string) => Record<string, string>
  fetch?: typeof fetch
  /** Throws when the request breaks a limit only this vendor has. */
  buildBody: (call: EvaluationCall) => unknown
  parseResponse: (response: unknown) => {
    answers: EvaluationAnswers
    usage: ModelUsage
    /** The version that answered, when the vendor reports one behind an alias. */
    model?: string
  }
}

export async function executeEvaluation(
  request: ProviderRequest,
  adapter: EvaluationAdapter
): Promise<ProviderResponse | StreamingExecution> {
  const { vendor } = adapter
  if (!request.apiKey) throw new UserFailure(`API key is required for ${vendor}`)
  if (!request.evaluation) {
    throw new Error(`${request.model} requires evaluation state and questions`)
  }
  if (
    request.messages?.length ||
    request.systemPrompt ||
    request.context ||
    request.tools?.length ||
    request.responseFormat
  ) {
    throw new Error(
      `${request.model} accepts evaluation state and questions, not chat messages, tools, or response formats`
    )
  }

  const { state, questions } = parseEvaluationInput(request.evaluation)
  const media = toEvaluationMedia(request.model, request.evaluation.files)
  const body = adapter.buildBody({ model: request.model, state, questions, media })
  const start = Date.now()
  const startTime = new Date(start).toISOString()
  const result = adapter.parseResponse(
    await postEvaluation({
      vendor,
      url: adapter.url,
      headers: adapter.headers(request.apiKey),
      fetch: adapter.fetch,
      body,
      abortSignal: request.abortSignal,
      fileBytes: media.reduce((total, { data }) => total + data.length, 0),
    })
  )
  const answers = matchEvaluationAnswers(vendor, result.answers, questions)
  const model = result.model ?? request.model
  const content = JSON.stringify(answers)
  const { input, output, cacheRead = 0, cacheWrites = [] } = result.usage
  const cacheWrite = cacheWrites.reduce((total, write) => total + write.tokens, 0)
  const tokens = {
    input,
    output,
    total: input + output + cacheRead + cacheWrite,
    ...(cacheRead > 0 && { cacheRead }),
    ...(cacheWrite > 0 && { cacheWrite }),
  }
  const cost = priceModelUsage(request.model, result.usage, LIST_PRICE_POLICY)

  if (request.stream) {
    return createStreamingExecution({
      model,
      providerStartTime: start,
      providerStartTimeISO: startTime,
      timing: { kind: 'simple', segmentName: model },
      initialTokens: tokens,
      initialCost: cost,
      isStreaming: true,
      streamFormat: 'agent-events-v1',
      createStream: ({ output, finalizeTiming }) => {
        output.content = content
        output.answers = answers
        finalizeTiming()
        return createSettledAgentEventStream(content)
      },
    })
  }

  const end = Date.now()
  return {
    content,
    answers,
    model,
    tokens,
    cost,
    timing: {
      startTime,
      endTime: new Date(end).toISOString(),
      duration: end - start,
      modelTime: end - start,
      toolsTime: 0,
      iterations: 1,
      timeSegments: [
        {
          type: 'model',
          name: model,
          startTime: start,
          endTime: end,
          duration: end - start,
          tokens,
          cost,
        },
      ],
    },
  }
}
