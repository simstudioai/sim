import { readResponseTextWithLimit, tryParseJson } from '@/lib/core/utils/stream-limits'
import { extractErrorMessage } from '@/tools/error-extractors'

/** A provider's failed response, its body parsed as JSON or kept as text. */
interface ProviderFailure {
  status: number
  statusText: string
  data: unknown
}

/**
 * A provider refusing a request, carrying its HTTP status. With `exposeFailure`, it also carries
 * the status text and body, which the tool executor copies onto the failed tool's output.
 */
export class ProviderResponseError extends Error {
  declare readonly statusText?: string
  declare readonly data?: unknown

  constructor(
    message: string,
    readonly status: number,
    failure?: ProviderFailure
  ) {
    super(message)
    if (failure) Object.assign(this, { statusText: failure.statusText, data: failure.data })
  }
}

interface ReadProviderJsonOptions {
  /** Names the body in the size-limit error, such as `Iru response`. */
  label: string
  maxBytes: number
  /** An `ErrorExtractorId` for the provider's errors, or a function that words the message. */
  errorMessage: string | ((failure: ProviderFailure) => string)
  signal?: AbortSignal
  /** Attach the status text and parsed body to the thrown error, not just the status. */
  exposeFailure?: boolean
}

/**
 * Reads a provider response up to `maxBytes` and returns its body parsed as JSON, or as text when
 * it is not JSON. A response that is not ok throws a {@link ProviderResponseError} instead,
 * worded by `errorMessage`.
 */
export async function readProviderJson(
  response: Response,
  options: ReadProviderJsonOptions
): Promise<unknown> {
  const text = await readResponseTextWithLimit(response, {
    maxBytes: options.maxBytes,
    label: options.label,
    signal: options.signal,
  })
  const data = tryParseJson(text, text)
  if (response.ok) return data

  const failure = { status: response.status, statusText: response.statusText, data }
  const message =
    typeof options.errorMessage === 'function'
      ? options.errorMessage(failure)
      : extractErrorMessage(failure, options.errorMessage)
  throw new ProviderResponseError(
    message,
    failure.status,
    options.exposeFailure ? failure : undefined
  )
}
