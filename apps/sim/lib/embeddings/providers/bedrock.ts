import {
  BedrockRuntimeClient,
  type BedrockRuntimeServiceException,
  InvokeModelCommand,
} from '@aws-sdk/client-bedrock-runtime'
import { sha256Hex } from '@sim/security/hash'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { getAwsCredentials } from '@/lib/core/config/aws'
import { organizationAwsRequestHandler } from '@/lib/core/network/organization-aws-handler.server'
import { awsRequestHandler } from '@/lib/core/network/proxy-agent.server'
import type {
  BedrockEmbeddingAdapterContext,
  EmbeddingAdapterFactory,
  EmbeddingProviderRequest,
} from '@/lib/embeddings/types'
import { getCachedProviderClient } from '@/providers/client-cache'

/**
 * Titan Text Embeddings takes one `inputText` per InvokeModel call, so a batch
 * is sent as that many calls. Batching keeps the client's per-request work
 * (admission, quota checks, checkpoints) per batch rather than per chunk.
 */
const TITAN_MAX_ITEMS_PER_REQUEST = 8

/** InvokeModel calls in flight for one batch. */
const TITAN_CALLS_PER_BATCH = 4

interface TitanEmbeddingResponse {
  embedding?: number[]
  inputTextTokenCount?: number
}

interface TitanBatchRequestBody {
  inputs: string[]
  dimensions?: number
}

/** One batch's vectors in input order, as `send` assembles them from its calls. */
interface TitanBatchResponse {
  embeddings: number[][]
  /** Absent when any call omitted its count, so the client estimates instead. */
  inputTextTokenCount?: number
}

/** A body that is not a JSON object yields no vector, which the client's response validation rejects. */
function parseTitanBody(text: string): TitanEmbeddingResponse {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null ? (parsed as TitanEmbeddingResponse) : {}
  } catch {
    return {}
  }
}

/**
 * A Bedrock client per Region and credential. The deployment's own credentials
 * stay on Sim's network; a caller's access keys go out through the
 * organization's egress route, as every customer AWS call does.
 */
function getBedrockClient({ region, accessKeys }: BedrockEmbeddingAdapterContext) {
  if (!accessKeys) {
    return getCachedProviderClient(
      `bedrock-embeddings::${region}::default-chain`,
      () =>
        new BedrockRuntimeClient({
          region,
          credentials: getAwsCredentials(),
          requestHandler: awsRequestHandler(),
          maxAttempts: 1,
        })
    )
  }
  const { accessKeyId, secretAccessKey } = accessKeys
  return getCachedProviderClient(
    `bedrock-embeddings::${region}::${sha256Hex([accessKeyId, secretAccessKey].join('\0'))}`,
    () =>
      new BedrockRuntimeClient({
        region,
        credentials: { accessKeyId, secretAccessKey },
        requestHandler: organizationAwsRequestHandler({ http2: true }),
        maxAttempts: 1,
      })
  )
}

function isBedrockServiceException(error: unknown): error is BedrockRuntimeServiceException {
  return (
    error instanceof Error &&
    typeof (error as Partial<BedrockRuntimeServiceException>).$metadata?.httpStatusCode === 'number'
  )
}

/**
 * Turns an AWS error that carries an HTTP status into that response, so the
 * client classifies a Bedrock throttle, denial, or validation failure exactly
 * as it does any other provider's. Errors without a status (network failures,
 * aborts, credential resolution, a malformed body) are rethrown for the retry
 * layer to classify.
 */
function toErrorResponse(error: unknown): Response {
  if (!isBedrockServiceException(error)) throw error
  return Response.json(
    { __type: error.name, message: error.message },
    { status: error.$metadata.httpStatusCode }
  )
}

/**
 * Amazon Titan Text Embeddings through Bedrock's InvokeModel. Signed with
 * SigV4 by the AWS SDK, which also resolves the Region's endpoint, including
 * GovCloud and, when `AWS_USE_FIPS_ENDPOINT` is set, the FIPS endpoint.
 *
 * Titan renormalizes a reduced vector itself (`normalize` defaults to true), so
 * no local normalization is needed. The SDK's own retries are off: the
 * embedding client's retry loop owns backoff and rate-limit waits.
 */
export const createBedrockAdapter: EmbeddingAdapterFactory<BedrockEmbeddingAdapterContext> = (
  context
) => {
  const { modelName, region } = context
  return {
    maxItemsPerRequest: TITAN_MAX_ITEMS_PER_REQUEST,
    callPerInput: true,
    buildRequest: ({ inputs, dimensions }) => ({
      apiUrl: `bedrock-runtime:${region}/${modelName}`,
      headers: {},
      body: { inputs, dimensions } satisfies TitanBatchRequestBody,
      parse: (json) => (json as TitanBatchResponse).embeddings,
      parseTokens: (json) => (json as TitanBatchResponse).inputTextTokenCount,
    }),
    /**
     * Sends one InvokeModel call per input and answers with the batch's
     * vectors. The first failure cancels the calls still in flight and becomes
     * the batch's response, so the client retries the batch as a whole.
     */
    send: async (request: EmbeddingProviderRequest, signal: AbortSignal) => {
      const { inputs, dimensions } = request.body as TitanBatchRequestBody
      const client = getBedrockClient(context)
      const batchController = new AbortController()
      const cancelBatch = () => batchController.abort(signal.reason)
      signal.addEventListener('abort', cancelBatch, { once: true })
      if (signal.aborted) cancelBatch()
      try {
        const results = await mapWithConcurrency(inputs, TITAN_CALLS_PER_BATCH, async (input) => {
          try {
            const output = await client.send(
              new InvokeModelCommand({
                modelId: modelName,
                contentType: 'application/json',
                accept: 'application/json',
                body: JSON.stringify({
                  inputText: input,
                  ...(dimensions !== undefined && { dimensions }),
                }),
              }),
              { abortSignal: batchController.signal }
            )
            return parseTitanBody(new TextDecoder().decode(output.body))
          } catch (error) {
            batchController.abort()
            throw error
          }
        })
        const counts = results.map((result) => result.inputTextTokenCount)
        /** A missing vector stays empty so the client's response validation rejects it. */
        return Response.json({
          embeddings: results.map((result) => result.embedding ?? []),
          inputTextTokenCount: counts.every((count): count is number => typeof count === 'number')
            ? counts.reduce((sum, count) => sum + count, 0)
            : undefined,
        } satisfies TitanBatchResponse)
      } catch (error) {
        signal.throwIfAborted()
        return toErrorResponse(error)
      } finally {
        signal.removeEventListener('abort', cancelBatch)
      }
    },
  }
}
