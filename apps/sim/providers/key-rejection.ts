import { BedrockRuntimeServiceException } from '@aws-sdk/client-bedrock-runtime'
import { findCause } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import type { ProviderKeySource } from '@/lib/api-key/byok'
import { isHosted } from '@/lib/core/config/env-flags'
import { markFailureKind } from '@/lib/core/errors/failure-log'
import type { StreamingExecution } from '@/executor/types'

/** Bedrock's SDK carries the HTTP status in `$metadata`, not `status`. */
function hasKeyRejectionStatus(value: unknown): boolean {
  const status =
    value instanceof BedrockRuntimeServiceException
      ? value.$metadata.httpStatusCode
      : isRecordLike(value)
        ? value.status
        : undefined
  return status === 401 || status === 402 || status === 403
}

/**
 * A provider's 401, 402 or 403, on the thrown value itself (which need not be an `Error`) or
 * anywhere in its cause chain, where adapters keep the SDK error.
 */
export function isProviderKeyRejection(error: unknown): boolean {
  if (hasKeyRejectionStatus(error)) return true
  return findCause(error, (link): link is Error => hasKeyRejectionStatus(link)) !== undefined
}

/**
 * Attributes a provider's rejection of the key to its owner: a workspace or caller key is the
 * author's, and so is any key on a self-hosted deployment (its operator's). Sim's own key on hosted
 * Sim, or a key of unknown origin, stays internal so it pages.
 */
export function attributeProviderKeyRejection(
  error: unknown,
  source: ProviderKeySource | undefined
): void {
  if (!isProviderKeyRejection(error)) return
  const authorsKey = !isHosted || source === 'workspace' || source === 'caller'
  markFailureKind(error, authorsKey ? 'user' : 'internal')
}

/**
 * Attributes a key rejection that fails a stream after the provider call returned: a streamed tool
 * loop sends its later requests from inside the stream, where the call's own catch cannot see them.
 */
export function attributeStreamedKeyRejection(
  response: StreamingExecution,
  source: ProviderKeySource | undefined
): void {
  const reader = response.stream.getReader()
  response.stream = new ReadableStream(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read()
          if (done) controller.close()
          else controller.enqueue(value)
        } catch (error) {
          attributeProviderKeyRejection(error, source)
          /** Consumers rebuild a non-`Error` without its cause, which would drop the mark. */
          controller.error(
            error instanceof Error ? error : new Error(String(error), { cause: error })
          )
        }
      },
      cancel: (reason) => reader.cancel(reason),
    },
    /** Pulls only when the consumer reads, so the provider stream is not started early. */
    { highWaterMark: 0 }
  )
}
