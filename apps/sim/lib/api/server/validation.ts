import { type NextRequest, NextResponse } from 'next/server'
import { ZodError, type z } from 'zod'
import type {
  AnyApiRouteContract,
  ApiSchema,
  ContractBody,
  ContractHeaders,
  ContractParams,
  ContractQuery,
} from '@/lib/api/contracts'
import {
  blankQueryValueValidationError,
  duplicateQueryValueValidationError,
} from '@/lib/api/server/blank-query-values'
import { nulByteValidationError } from '@/lib/api/server/nul-bytes'
import { env } from '@/lib/core/config/env'
import {
  assertContentLengthWithinLimit,
  isPayloadSizeLimitError,
  readStreamToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'

/**
 * Next.js buffers the client body for the proxy and *silently truncates* anything
 * past `experimental.proxyClientMaxBodySize` (default 10 MB), and `apps/sim/proxy.ts`
 * matches every `/api` route except the few its matcher excludes (see
 * {@link ParseRequestOptions.bypassesProxy}). A larger body therefore reaches the
 * handler as a truncated prefix, which fails JSON parsing — so an oversized request
 * has to be rejected on its declared size before it is read, or the truncation gets
 * misreported as a malformed body.
 */
export const PROXY_CLIENT_MAX_BODY_BYTES = 10 * 1024 * 1024

/** The 413 body text `parseJsonBody` answers with, reused by routes that refuse an oversized body another way. */
export function bodyTooLargeMessage(maxBytes: number): string {
  return `Request body exceeds the maximum allowed size of ${maxBytes} bytes`
}

/**
 * Default upper bound on the JSON request body that contract routes will read
 * and parse into memory. Without a cap an unauthenticated caller could buffer a
 * large body before schema validation runs. Override per-route via
 * `ParseRequestOptions.maxBodyBytes`.
 *
 * Falls back to 50 MB if the env value is missing or non-numeric so a misconfig
 * can never silently disable the cap (a NaN limit would never reject), then
 * clamps to {@link PROXY_CLIENT_MAX_BODY_BYTES} because the app can never
 * actually receive more than the proxy forwards.
 */
export const DEFAULT_MAX_JSON_BODY_BYTES = Math.min(
  Number.parseInt(env.API_MAX_JSON_BODY_BYTES, 10) || 50 * 1024 * 1024,
  PROXY_CLIENT_MAX_BODY_BYTES
)

/**
 * Clamps a per-route body cap to {@link PROXY_CLIENT_MAX_BODY_BYTES}.
 *
 * A route that raises `maxBodyBytes` above the proxy ceiling cannot actually
 * receive a body that large: the proxy truncates the stream, the handler parses
 * a prefix, and the caller gets `400 "Request body must be valid JSON"` for a
 * request whose only fault was its size. Clamping at the point of use turns that
 * into an accurate `413`; nothing that succeeds today changes, because a body
 * over the ceiling already fails — just less honestly.
 *
 * Consequence worth keeping in view: `MAX_WORKSPACE_FILE_INLINE_BODY_BYTES`
 * (70 MB) exists so a 50 MiB file can be sent inline as base64, and that ceiling
 * stays unreachable until `experimental.proxyClientMaxBodySize` is raised in
 * `apps/sim/next.config.ts`. Raising it changes the memory profile of every
 * `/api` route, so it is a separate decision — this clamp only makes the limit
 * that is actually in force report itself correctly. A route the proxy matcher
 * excludes is never buffered, so it declares `bypassesProxy` and keeps its own cap.
 */
function clampToProxyLimit(maxBytes: number, bypassesProxy = false): number {
  return bypassesProxy ? maxBytes : Math.min(maxBytes, PROXY_CLIENT_MAX_BODY_BYTES)
}

export interface ValidationErrorBody {
  error: string
  details: z.core.$ZodIssue[]
}

type ValidationResult<S extends ApiSchema> =
  | { success: true; data: z.output<S> }
  | { success: false; response: NextResponse<unknown>; error: z.ZodError }

export interface ParsedRequest<C extends AnyApiRouteContract> {
  params: ContractParams<C>
  query: ContractQuery<C>
  body: ContractBody<C>
  headers: ContractHeaders<C>
}

interface RouteContextWithParams {
  params?:
    | Promise<Record<string, string | string[] | undefined>>
    | Record<string, string | string[] | undefined>
}

/** The request part a validation failure came from, named as OpenAPI's parameter `in`. */
export type RequestSlice = 'path' | 'query' | 'header' | 'body'

export interface ParseRequestOptions {
  validationErrorResponse?: (error: z.ZodError) => NextResponse<unknown>
  /**
   * Like `validationErrorResponse`, but also told which request part failed, so
   * the renderer can name it. Takes precedence when both are set.
   */
  validationErrorResponseBySlice?: (error: z.ZodError, slice: RequestSlice) => NextResponse<unknown>
  invalidJsonResponse?: () => NextResponse<unknown>
  payloadTooLargeResponse?: () => NextResponse<unknown>
  invalidJson?: 'response' | 'throw'
  /**
   * Maximum number of bytes to read for the JSON body before rejecting with a
   * 413. Defaults to {@link DEFAULT_MAX_JSON_BODY_BYTES}. Raise this only for
   * routes that legitimately accept large JSON payloads (e.g. inline file uploads);
   * a value above what the proxy forwards is clamped — see {@link clampToProxyLimit}.
   */
  maxBodyBytes?: number
  /**
   * The route is excluded from the `apps/sim/proxy.ts` matcher, so Next never buffers or
   * truncates its body and {@link maxBodyBytes} applies unclamped.
   */
  bypassesProxy?: boolean
  /**
   * Stops reading the body once aborted, as a route's read deadline does; a body it stops is
   * answered by {@link bodyReadTimeoutResponse} (by default a 408).
   */
  bodyReadSignal?: AbortSignal
  bodyReadTimeoutResponse?: () => NextResponse<unknown>
  /** Treat an absent or whitespace-only body as `undefined` before contract validation. */
  optionalJsonBody?: boolean
  /**
   * See {@link blankQueryValueValidationError}. Opt-in, so the internal surface —
   * whose own clients send blanks today — is unaffected.
   */
  rejectBlankQueryValues?: boolean
  /**
   * See {@link duplicateQueryValueValidationError}. Opt-in on the same terms,
   * and only sound where no query parameter is declared as an array.
   */
  rejectDuplicateQueryValues?: boolean
}

export function serializeZodIssues(error: z.ZodError): z.core.$ZodIssue[] {
  return error.issues
}

export function isZodError(error: unknown): error is z.ZodError {
  return error instanceof ZodError
}

/** The default 408 for a request body {@link ParseRequestOptions.bodyReadSignal} stopped reading. */
function bodyReadTimeoutResponse(): NextResponse<{ error: string }> {
  return NextResponse.json({ error: 'Request body was not received in time' }, { status: 408 })
}

/** The default 400 for a request body that is not valid JSON. */
export function invalidJsonBodyResponse(): NextResponse<{ error: string }> {
  return NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400 })
}

export function validationErrorResponse(
  error: z.ZodError,
  message = 'Validation error',
  status = 400
): NextResponse<ValidationErrorBody> {
  return NextResponse.json({ error: message, details: serializeZodIssues(error) }, { status })
}

export function getValidationErrorMessage(
  error: z.ZodError,
  fallback = 'Invalid request data'
): string {
  return error.issues[0]?.message || fallback
}

export function validationErrorResponseFromError(
  error: unknown,
  message = 'Validation error',
  status = 400
): NextResponse<ValidationErrorBody> | null {
  if (!isZodError(error)) return null
  return validationErrorResponse(error, message, status)
}

const REQUEST_BODY_LABEL = 'Request body'

/**
 * Reads the JSON body while enforcing a byte cap. The body is read through a
 * size-limited stream so chunked/streamed bodies are bounded even when the
 * `content-length` header is absent or lies about the true size. When no
 * readable stream is available (e.g. a mocked request) the content-length guard
 * is the only bound and parsing falls back to {@link Request.json}. Decoding
 * uses {@link TextDecoder} so a leading UTF-8 BOM is stripped, matching the spec
 * "UTF-8 decode" behavior of `request.json()`.
 */
async function readJsonBodyWithLimit(
  request: Request,
  maxBytes: number,
  signal?: AbortSignal
): Promise<unknown> {
  assertContentLengthWithinLimit(request.headers, maxBytes, REQUEST_BODY_LABEL)

  const stream = request.body
  if (!stream) {
    return request.json()
  }

  const buffer = await readStreamToBufferWithLimit(stream, {
    maxBytes,
    label: REQUEST_BODY_LABEL,
    signal,
  })
  return JSON.parse(new TextDecoder().decode(buffer))
}

export async function parseJsonBody(
  request: Request,
  invalidJson: ParseRequestOptions['invalidJson'] = 'response',
  maxBytes: number = DEFAULT_MAX_JSON_BODY_BYTES,
  bypassesProxy = false,
  signal?: AbortSignal
): Promise<
  | { success: true; data: unknown }
  | {
      success: false
      reason: 'too_large' | 'invalid_json' | 'timeout'
      response: NextResponse<{ error: string }>
    }
> {
  const limit = clampToProxyLimit(maxBytes, bypassesProxy)
  try {
    return { success: true, data: await readJsonBodyWithLimit(request, limit, signal) }
  } catch (error) {
    if (invalidJson === 'throw') throw error
    if (signal?.aborted) {
      return { success: false, reason: 'timeout', response: bodyReadTimeoutResponse() }
    }
    if (isPayloadSizeLimitError(error)) {
      return {
        success: false,
        reason: 'too_large',
        response: NextResponse.json({ error: bodyTooLargeMessage(limit) }, { status: 413 }),
      }
    }
    return {
      success: false,
      reason: 'invalid_json',
      response: invalidJsonBodyResponse(),
    }
  }
}

/**
 * Reads an entirely optional JSON body with the standard byte cap. An absent
 * or empty body resolves to `{ success: true, data: undefined }`; malformed
 * JSON and oversized payloads return the standard 400/413 error responses.
 * Use for endpoints whose body may be omitted altogether (e.g. optional
 * metadata on a deploy call) — `parseJsonBody` rejects empty bodies.
 */
export async function parseOptionalJsonBody(
  request: Request,
  maxBytes: number = DEFAULT_MAX_JSON_BODY_BYTES,
  bypassesProxy = false,
  signal?: AbortSignal
): Promise<
  | { success: true; data: unknown }
  | {
      success: false
      reason: 'too_large' | 'invalid_json' | 'timeout'
      response: NextResponse<{ error: string }>
    }
> {
  const limit = clampToProxyLimit(maxBytes, bypassesProxy)
  try {
    assertContentLengthWithinLimit(request.headers, limit, REQUEST_BODY_LABEL)

    const stream = request.body
    const text = stream
      ? new TextDecoder().decode(
          await readStreamToBufferWithLimit(stream, {
            maxBytes: limit,
            label: REQUEST_BODY_LABEL,
            signal,
          })
        )
      : await request.text()

    if (!text.trim()) {
      return { success: true, data: undefined }
    }
    return { success: true, data: JSON.parse(text) }
  } catch (error) {
    if (signal?.aborted) {
      return { success: false, reason: 'timeout', response: bodyReadTimeoutResponse() }
    }
    if (isPayloadSizeLimitError(error)) {
      return {
        success: false,
        reason: 'too_large',
        response: NextResponse.json({ error: bodyTooLargeMessage(limit) }, { status: 413 }),
      }
    }
    return {
      success: false,
      reason: 'invalid_json',
      response: invalidJsonBodyResponse(),
    }
  }
}

export function searchParamsToObject(
  searchParams: URLSearchParams
): Record<string, string | string[]> {
  const output: Record<string, string | string[]> = {}

  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key)
    output[key] = values.length > 1 ? values : (values[0] ?? '')
  }

  return output
}

function headersToObject(headers: Headers): Record<string, string> {
  const output: Record<string, string> = {}
  headers.forEach((value, key) => {
    output[key] = value
  })
  return output
}

async function parseContextParams<TContext>(
  context: TContext
): Promise<Record<string, string | string[] | undefined>> {
  const candidate = context as RouteContextWithParams
  if (!candidate.params) return {}
  return await candidate.params
}

function shouldReadJsonBody<C extends AnyApiRouteContract>(contract: C): boolean {
  return Boolean(contract.body) && contract.method !== 'GET'
}

export async function parseRequest<C extends AnyApiRouteContract, TContext>(
  contract: C,
  request: NextRequest,
  context: TContext,
  options?: ParseRequestOptions
): Promise<
  { success: true; data: ParsedRequest<C> } | { success: false; response: NextResponse<unknown> }
> {
  const rawParams = await parseContextParams(context)
  const rawQuery = searchParamsToObject(request.nextUrl.searchParams)
  const rawHeaders = headersToObject(request.headers)

  let body: unknown
  if (shouldReadJsonBody(contract)) {
    const parsedBody = options?.optionalJsonBody
      ? await parseOptionalJsonBody(
          request,
          options.maxBodyBytes,
          options.bypassesProxy,
          options.bodyReadSignal
        )
      : await parseJsonBody(
          request,
          options?.invalidJson,
          options?.maxBodyBytes,
          options?.bypassesProxy,
          options?.bodyReadSignal
        )
    if (!parsedBody.success) {
      if (options?.bodyReadTimeoutResponse && parsedBody.reason === 'timeout') {
        return { success: false, response: options.bodyReadTimeoutResponse() }
      }
      if (
        options?.invalidJsonResponse &&
        'reason' in parsedBody &&
        parsedBody.reason === 'invalid_json'
      ) {
        return { success: false, response: options.invalidJsonResponse() }
      }
      if (
        options?.payloadTooLargeResponse &&
        'reason' in parsedBody &&
        parsedBody.reason === 'too_large'
      ) {
        return { success: false, response: options.payloadTooLargeResponse() }
      }
      return parsedBody
    }
    body = parsedBody.data
  }

  if (options?.rejectDuplicateQueryValues) {
    const duplicated = duplicateQueryValueValidationError(rawQuery)
    if (duplicated) {
      return {
        success: false,
        response: projectValidationError(duplicated, 'query', options),
      }
    }
  }

  if (options?.rejectBlankQueryValues) {
    const blank = blankQueryValueValidationError(rawQuery)
    if (blank) {
      return { success: false, response: projectValidationError(blank, 'query', options) }
    }
  }

  const params = contract.params
    ? validateRequestSchema(contract.params, rawParams, 'path', options)
    : undefined
  if (params && !params.success) return params

  const query = contract.query
    ? validateRequestSchema(contract.query, rawQuery, 'query', options)
    : undefined
  if (query && !query.success) return query

  const headers = contract.headers
    ? validateRequestSchema(contract.headers, rawHeaders, 'header', options)
    : undefined
  if (headers && !headers.success) return headers

  const parsedBody = contract.body
    ? validateRequestSchema(contract.body, body, 'body', options)
    : undefined
  if (parsedBody && !parsedBody.success) return parsedBody

  const nulBytes =
    rejectNulBytes(params?.data, 'path', options) ??
    rejectNulBytes(query?.data, 'query', options) ??
    rejectNulBytes(parsedBody?.data, 'body', options)
  if (nulBytes) return nulBytes

  return {
    success: true,
    data: {
      params: params?.data as ContractParams<C>,
      query: query?.data as ContractQuery<C>,
      headers: headers?.data as ContractHeaders<C>,
      body: parsedBody?.data as ContractBody<C>,
    },
  }
}

/**
 * Applies {@link nulByteValidationError} to one validated request slice and
 * projects a hit through the same error renderer the schema failures use, so a
 * NUL is a 400 in every surface's own envelope instead of a driver-level 500.
 */
function rejectNulBytes(
  data: unknown,
  slice: RequestSlice,
  options?: ParseRequestOptions
): { success: false; response: NextResponse<unknown> } | null {
  const error = nulByteValidationError(data)
  if (!error) return null
  return { success: false, response: projectValidationError(error, slice, options) }
}

/** Renders a validation failure through the caller's envelope when it supplies one. */
function projectValidationError(
  error: z.ZodError,
  slice: RequestSlice,
  options?: ParseRequestOptions
): NextResponse<unknown> {
  if (options?.validationErrorResponseBySlice) {
    return options.validationErrorResponseBySlice(error, slice)
  }
  return options?.validationErrorResponse
    ? options.validationErrorResponse(error)
    : validationErrorResponse(error)
}

function validateRequestSchema<S extends ApiSchema>(
  schema: S,
  data: unknown,
  slice: RequestSlice,
  options?: ParseRequestOptions
): ValidationResult<S> {
  const result = schema.safeParse(data)
  if (!result.success) {
    return {
      success: false,
      response: projectValidationError(result.error, slice, options),
      error: result.error,
    }
  }

  return { success: true, data: result.data }
}
