import { markFailureKind } from '@/lib/core/errors/failure-log'
import { OutboundAdmissionError } from '@/lib/core/network/admission'
import {
  type PinnedConnectionPool,
  secureFetchWithValidation,
} from '@/lib/core/security/input-validation.server'
import {
  atlassianErrorMessages,
  atlassianRejectionHints,
  atlassianRejectionKinds,
} from '@/lib/knowledge/live/atlassian-errors'
import type { NativeClient, NativeRequestOptions } from '@/lib/knowledge/live/types'
import {
  type SearchFailureReason,
  withSearchRequestDiagnostics,
} from '@/lib/knowledge/search/diagnostics'
import {
  isGoogleDownloadPolicyReason,
  isGoogleExportSizeReason,
  isGoogleQuotaReason,
  safeGoogleErrorReasons,
} from '@/connectors/google-workspace/api-errors'

export class NativeSearchError extends Error {
  constructor(
    readonly status: 'reconnect' | 'rate_limited' | 'unavailable' | 'timeout',
    message: string,
    readonly retryAfterSeconds?: number,
    /** The provider's HTTP status, when the failure is a plain non-success response. */
    readonly httpStatus?: number,
    readonly diagnosticCode: SearchFailureReason = 'provider_validation',
    /** The provider's own words for why it refused the request, never shown unfiltered. */
    readonly providerMessages: readonly string[] = [],
    /** The native query the provider refused, as sent, set only by the search that sent it. */
    readonly refusedQuery?: string
  ) {
    super(message)
  }

  /** This refusal, recorded as one of `query`, the native query as the search sent it. */
  refusing(query: string): NativeSearchError {
    return new NativeSearchError(
      this.status,
      this.message,
      this.retryAfterSeconds,
      this.httpStatus,
      this.diagnosticCode,
      this.providerMessages,
      query
    )
  }

  /**
   * The message for a caller whose own native query is `query`, with why the provider refused it,
   * so the next query can correct it. The provider's words are given only when it refused exactly
   * that query: Sim's scope added to it, such as a project the source settings select, may be
   * quoted back, so a refusal of a scoped query is described in Sim's own words instead.
   */
  messageFor(query: string | undefined): string {
    if (!query || this.refusedQuery === undefined) return this.message
    const [lead, reasons] =
      this.refusedQuery === query
        ? ['The provider said:', this.providerMessages]
        : ['Likely cause:', atlassianRejectionHints(this.providerMessages)]
    return reasons.length ? `${this.message} ${lead} ${reasons.join(' ')}` : this.message
  }
}

/**
 * Sim's own refusal of a search or read, with `refusal`, a static snake_case code naming why, so
 * diagnostics can tell refusals apart without logging their message.
 */
export class NativeRefusal extends NativeSearchError {
  constructor(
    readonly refusal: string,
    message: string,
    httpStatus?: number
  ) {
    super('unavailable', message, undefined, httpStatus)
  }
}

/**
 * Google's refusal to export or download a file whose owner, shared drive or data-loss policy
 * disabled downloading for this user, with the provider's HTTP status when Google itself refused.
 * Attributed to the provider: Google decided it from the file's own settings, never Sim.
 */
export function googleDownloadRefusal(httpStatus?: number): NativeSearchError {
  return markFailureKind(
    new NativeSearchError(
      'unavailable',
      'The file owner has disabled downloading for viewers. Open the source.',
      undefined,
      httpStatus,
      'provider_policy'
    ),
    'third_party_client'
  )
}

/** Provider requests one native search may make, including discovery and verification. */
export const NATIVE_SEARCH_REQUEST_BUDGET = 30
/**
 * Response timeout for a request whose body the provider renders before it responds, such as a
 * Google Docs export or a Confluence page view: a large document can take longer than ten seconds
 * to start, and the read's own deadline already bounds the wait.
 */
export const NATIVE_DOCUMENT_BODY_TIMEOUT_MS = 15_000
/** Decoded bytes allowed in any native provider response, including file downloads. */
export const NATIVE_RESPONSE_MAX_BYTES = 4 * 1024 * 1024

/**
 * Sibling hosts a provider's token may reach, each only from its own provider origin: Google
 * serves Sheets apart from Drive, and Slack serves file contents apart from its Web API. Slack's
 * file host follows redirects only within itself: Slack sends a token it will not serve to a
 * workspace sign-in page, which must be refused rather than read as the file.
 */
const NATIVE_SERVICES = {
  sheets: {
    origin: 'https://www.googleapis.com',
    hostname: 'sheets.googleapis.com',
    maxRedirects: 0,
  },
  slackFiles: { origin: 'https://slack.com', hostname: 'files.slack.com', maxRedirects: 3 },
} as const

function assertSameHost(requested: URL, target: string) {
  const next = new URL(target)
  if (next.origin !== requested.origin)
    throw new NativeSearchError(
      'unavailable',
      `The provider redirected this file to ${next.hostname}, outside its file host. Open the source.`
    )
}

/** A sibling host a request may target instead of its client's provider origin. */
export type NativeService = keyof typeof NATIVE_SERVICES

/** Tokens only go to a code-selected provider origin; a redirect never carries them elsewhere. */
export function createNativeClient(input: {
  origin: string
  accessToken: string
  /** Credential-bound provider headers; never taken from search arguments. */
  credentialHeaders?: Readonly<Record<string, string>>
  signal: AbortSignal
  /** Reuses connections across this client's requests; the caller owns its lifetime. */
  pool?: PinnedConnectionPool
  /** Requests this client may make; defaults to one search's budget. */
  requestBudget?: number
}): NativeClient {
  let requests = 0
  const budget = input.requestBudget ?? NATIVE_SEARCH_REQUEST_BUDGET
  const charge = () => {
    if (++requests > budget)
      throw new NativeSearchError(
        'unavailable',
        'Request budget reached. Narrow the query.',
        undefined,
        undefined,
        'request_budget_exceeded'
      )
  }
  async function request<T>(
    path: string,
    options:
      | (NativeRequestOptions & {
          query?: Record<string, string | string[]>
          body?: unknown
          uncharged?: boolean
        })
      | undefined,
    read: (response: Awaited<ReturnType<typeof secureFetchWithValidation>>) => Promise<T>
  ) {
    const signal = options?.signal ? AbortSignal.any([input.signal, options.signal]) : input.signal
    return withSearchRequestDiagnostics(
      { transport: 'native_http', method: options?.body ? 'POST' : 'GET' },
      async (record) => {
        signal.throwIfAborted()
        if (!options?.uncharged) charge()
        const url = new URL(input.origin)
        const service = options?.service ? NATIVE_SERVICES[options.service] : undefined
        if (service) {
          if (url.origin !== service.origin) throw new Error('Invalid provider service')
          url.hostname = service.hostname
        }
        if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\'))
          throw new Error('Invalid provider path')
        url.pathname = `${url.pathname.replace(/\/$/, '')}${path}`
        for (const [key, value] of Object.entries(options?.query ?? {})) {
          for (const item of Array.isArray(value) ? value : [value])
            url.searchParams.append(key, item)
        }
        const response = await secureFetchWithValidation(url.toString(), {
          profile: 'configuredEndpoint',
          headers: {
            ...(input.credentialHeaders ?? { Authorization: `Bearer ${input.accessToken}` }),
            Accept:
              url.hostname === 'api.github.com'
                ? 'application/vnd.github.text-match+json'
                : 'application/json',
            ...(url.hostname === 'api.github.com' ? { 'X-GitHub-Api-Version': '2026-03-10' } : {}),
            ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
          },
          method: options?.body ? 'POST' : 'GET',
          ...(options?.body ? { body: JSON.stringify(options.body) } : {}),
          signal,
          timeout: options?.timeoutMs ?? 10_000,
          maxResponseBytes: NATIVE_RESPONSE_MAX_BYTES,
          maxRedirects: service?.maxRedirects ?? 0,
          ...(service?.maxRedirects
            ? { assertRedirectTarget: (target: string) => assertSameHost(url, target) }
            : {}),
          acceptCompressed: true,
          connectionPool: input.pool,
        }).catch((error: unknown) => {
          if (error instanceof OutboundAdmissionError)
            throw new NativeSearchError(
              error.status === 429 ? 'rate_limited' : 'unavailable',
              error.message,
              Math.ceil(error.retryAfterMs / 1000),
              undefined,
              'outbound_admission'
            )
          throw error
        })
        record({ httpStatus: response.status })
        if (!response.ok) {
          /** Reading the small error body also returns a pooled connection for reuse. */
          let quotaExceeded = false
          let downloadRestricted = false
          let exportTooLarge = false
          let providerMessages: string[] = []
          if (response.status === 403 && url.hostname.endsWith('.googleapis.com')) {
            const body = await response.json().catch(() => null)
            const error = object(object(body).error)
            const reasons = [...array(error.errors), ...array(error.details)].map((entry) =>
              string(entry.reason)
            )
            // Google reports quota exhaustion in the body, without other providers' rate-limit headers.
            quotaExceeded =
              error.status === 'RESOURCE_EXHAUSTED' || reasons.some(isGoogleQuotaReason)
            downloadRestricted = reasons.some(isGoogleDownloadPolicyReason)
            exportTooLarge = reasons.some(isGoogleExportSizeReason)
            record({ providerReasons: safeGoogleErrorReasons(reasons) })
          } else if (
            (response.status === 400 || response.status === 422) &&
            url.hostname === 'api.atlassian.com'
          ) {
            providerMessages = atlassianErrorMessages(await response.json().catch(() => null))
            record({ providerReasons: atlassianRejectionKinds(providerMessages) })
          } else await response.text().catch(() => '')
          if (
            response.status === 429 ||
            quotaExceeded ||
            (response.status === 403 &&
              (response.headers.get('retry-after') !== null ||
                response.headers.get('x-ratelimit-remaining') === '0'))
          ) {
            const retry = Number(response.headers.get('retry-after'))
            const reset = Number(response.headers.get('x-ratelimit-reset'))
            const seconds = retry > 0 ? retry : reset > 0 ? Math.ceil(reset - Date.now() / 1000) : 0
            throw new NativeSearchError(
              'rate_limited',
              'Provider rate limit reached. Try again later.',
              Number.isFinite(seconds) && seconds > 0 ? seconds : undefined,
              response.status,
              'provider_rate_limited'
            )
          }
          if (downloadRestricted) throw googleDownloadRefusal(response.status)
          if (exportTooLarge)
            throw new NativeSearchError(
              'unavailable',
              'This file is too large for Google to export (over 10 MB). Open the source.',
              undefined,
              response.status,
              'provider_http_error'
            )
          if (response.status === 401 || response.status === 403)
            throw new NativeSearchError(
              'reconnect',
              url.hostname === 'api.github.com'
                ? 'GitHub denied access. Reconnect your account and check that the GitHub App has access to this repository, with read permissions for Contents, Issues, and Pull requests.'
                : 'The provider denied access. Reconnect your account with search and read permissions.',
              undefined,
              response.status,
              'provider_access_denied'
            )
          throw new NativeSearchError(
            'unavailable',
            response.status === 400 || response.status === 422
              ? `The provider rejected this query (${response.status}). Check its native query syntax and supported search scope.`
              : `Provider request failed (${response.status}).`,
            undefined,
            response.status,
            'provider_http_error',
            providerMessages
          )
        }
        return read(response)
      }
    )
  }
  return withJsonMemo({
    charge,
    remaining: () => Math.max(0, budget - requests),
    async json(path, options) {
      return request(path, options, (response) => response.json())
    },
    async bytes(path, query, options) {
      try {
        return await request(path, { ...options, query }, async (response) =>
          Buffer.from(await response.arrayBuffer())
        )
      } catch (error) {
        input.signal.throwIfAborted()
        throw error
      }
    },
    async text(path, query, options) {
      return request(path, { ...options, query }, (response) => response.text())
    },
  })
}

/**
 * The client with `signal` cancelling each of its requests, for work that may be abandoned
 * before the client's own operation ends. A memoized GET keeps only the client's signal, since
 * its response is shared with callers that did not abandon it.
 */
export function withRequestSignal(client: NativeClient, signal: AbortSignal): NativeClient {
  const scoped = (own?: AbortSignal) => (own ? AbortSignal.any([own, signal]) : signal)
  return {
    ...client,
    json: (path, options) =>
      client.json(
        path,
        options?.memo && !options.body ? options : { ...options, signal: scoped(options?.signal) }
      ),
    text: (path, query, options) =>
      client.text(path, query, { ...options, signal: scoped(options?.signal) }),
    bytes: (path, query, options) =>
      client.bytes(path, query, { ...options, signal: scoped(options?.signal) }),
  }
}

/**
 * Answers a repeated `memo` GET from the client's earlier response, including a failure, so a
 * rate-limited endpoint is not requested again. A client lives for one search or read, so a
 * memoized response never outlives the request that authorized it.
 */
export function withJsonMemo(client: NativeClient): NativeClient {
  const memo = new Map<string, Promise<unknown>>()
  return {
    ...client,
    json(...request) {
      const [path, options] = request
      if (!options?.memo || options.body) return client.json(...request)
      const key = JSON.stringify([path, options.query, options.service])
      let pending = memo.get(key)
      if (!pending) {
        pending = client.json(...request)
        memo.set(key, pending)
      }
      return pending
    },
  }
}

/** Only extract typed fields from untrusted provider JSON. */
export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}
}
export function string(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}
export function array(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(object) : []
}
export function textContent(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(textContent).filter(Boolean).join('\n')
  if (!value || typeof value !== 'object') return ''
  const node = object(value)
  return string(node.text) || textContent(node.content)
}
export const segment = (value: string) => encodeURIComponent(value)

/** Whether a reference names a git commit by its full or abbreviated SHA. */
export const isCommitSha = (value: string) => /^[\da-f]{7,40}$/i.test(value)
