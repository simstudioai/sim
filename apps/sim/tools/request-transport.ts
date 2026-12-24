import { isDeepStrictEqual } from 'node:util'
import { isPlainRecord } from '@sim/utils/object'
import { getMaxExecutionTimeout } from '@/lib/core/execution-limits'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import { refuseResolvedSecretProjection } from '@/executor/utils/resolved-secret-projection-refusal'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import {
  type ExecutableToolConfig,
  isInternalToolConfig,
  type ToolConfig,
  type ToolDefinition,
} from '@/tools/types'
import { assertNoDotPathSegments } from '@/tools/url-path'

const MODEL_INPUT_PROJECTION_ERROR_MESSAGE = 'Model input could not be safely projected'
const PRIVATE_MODEL_INPUT_EXTERNAL_URL_ERROR_MESSAGE =
  'Private model input provenance requires an in-process operation'
const PRIVATE_SECRET_PROVENANCE_EXTERNAL_URL_ERROR_MESSAGE =
  'Private secret provenance requires an in-process operation'
const EXTERNAL_REQUEST_URL_ERROR_MESSAGE = 'External tool requests require an absolute HTTP(S) URL'

export interface PreparedToolRequest {
  url: string
  method: string
  headers: Headers
  /** The readable body. {@link bodyEncoding} says how it is compressed when sent. */
  body?: string
  bodyEncoding?: 'gzip'
  timeout?: number
  proxyUrl?: string
  stripAuthOnRedirect?: boolean
  redirectPolicy?: HttpRedirectPolicy
}

function haveExactOwnKeys(
  selected: Record<string, unknown>,
  projected: Record<string, unknown>
): boolean {
  const selectedKeys = Reflect.ownKeys(selected)
  const projectedKeys = Reflect.ownKeys(projected)
  return (
    selectedKeys.length === projectedKeys.length &&
    selectedKeys.every((key) => typeof key === 'string' && Object.hasOwn(projected, key)) &&
    projectedKeys.every((key) => typeof key === 'string' && Object.hasOwn(selected, key))
  )
}

export function getOwnEnumerableDataEntries(
  record: Record<string, unknown>
): Array<[string, unknown]> | undefined {
  const entries: Array<[string, unknown]> = []
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== 'string') return undefined
    const descriptor = Object.getOwnPropertyDescriptor(record, key)
    if (!descriptor?.enumerable || !('value' in descriptor)) return undefined
    entries.push([key, descriptor.value])
  }
  return entries
}

function inspectSelectedModelInputRecord(
  tool: ToolDefinition,
  selected: unknown
): { record: Record<string, unknown>; entries: Array<[string, unknown]> } | undefined {
  if (!isPlainRecord(selected)) return undefined

  const entries = getOwnEnumerableDataEntries(selected)
  if (!entries || entries.some(([key]) => !Object.hasOwn(tool.params, key))) return undefined
  return { record: selected, entries }
}

/**
 * The projection step in progress when a refusal happened: selecting the model-visible params,
 * projecting their resolved secrets, re-selecting the projected copy, serializing it, applying it
 * back, or verifying the result. A refusal at `select` with no secret involved is a malformed
 * call, not a secret the projection caught.
 */
type ModelInputProjectionCheck =
  | 'select'
  | 'projection'
  | 'projected-selection'
  | 'serialization'
  | 'apply-projected'
  | 'verification'

export function projectToolModelInputParams(
  tool: ExecutableToolConfig,
  params: Record<string, any>,
  registry: ResolvedSecretTraceRegistry | undefined
): Record<string, any> {
  const modelInput = isInternalToolConfig(tool)
    ? tool.operation.modelInput
    : tool.request.modelInput
  if (!registry || modelInput?.mode !== 'project') return params

  let check: ModelInputProjectionCheck = 'select'
  let selectedEntries: Array<[string, unknown]> | undefined
  try {
    const selection = inspectSelectedModelInputRecord(tool, modelInput.select(params))
    if (!selection) throw new Error(MODEL_INPUT_PROJECTION_ERROR_MESSAGE)

    const { record: selected, entries } = selection
    selectedEntries = entries
    const originalSelectedParams: Record<string, unknown> = {}
    for (const [key] of entries) originalSelectedParams[key] = params[key]
    check = 'projection'
    const projection = registry.projectResolvedInputSelection(originalSelectedParams)
    if (!projection.complete) {
      throw new Error(MODEL_INPUT_PROJECTION_ERROR_MESSAGE)
    }

    check = 'projected-selection'
    const projectedParams = { ...params, ...projection.value }
    const projectedSelection = inspectSelectedModelInputRecord(
      tool,
      modelInput.select(projectedParams)
    )
    if (!projectedSelection || !haveExactOwnKeys(selected, projectedSelection.record)) {
      throw new Error(MODEL_INPUT_PROJECTION_ERROR_MESSAGE)
    }
    check = 'serialization'
    JSON.stringify(projectedSelection.record)

    if (!modelInput.applyProjected) return projectedParams

    check = 'apply-projected'
    const selectedParamsClone = structuredClone(originalSelectedParams)
    const patch = inspectSelectedModelInputRecord(
      tool,
      modelInput.applyProjected(selectedParamsClone, projectedSelection.record)
    )
    if (!patch || !haveExactOwnKeys(selected, patch.record)) {
      throw new Error(MODEL_INPUT_PROJECTION_ERROR_MESSAGE)
    }

    check = 'verification'
    const patchedParams = { ...projectedParams, ...patch.record }
    const verification = inspectSelectedModelInputRecord(tool, modelInput.select(patchedParams))
    if (
      !verification ||
      !haveExactOwnKeys(selected, verification.record) ||
      !isDeepStrictEqual(verification.record, projectedSelection.record)
    ) {
      throw new Error(MODEL_INPUT_PROJECTION_ERROR_MESSAGE)
    }

    return patchedParams
  } catch {
    refuseResolvedSecretProjection({
      site: 'tools.requestTransportModelInput',
      message: MODEL_INPUT_PROJECTION_ERROR_MESSAGE,
      registry,
      check,
      toolId: tool.id,
      paramKeys: selectedEntries?.map(([key]) => key),
    })
  }
}

function collectProvenanceSensitiveHeaders(
  tool: ToolConfig,
  params: Record<string, any>,
  headers: Headers,
  registry: ResolvedSecretTraceRegistry | undefined
): string[] {
  if (!registry) return []
  const projections = registry.projectResolvedInputSelections(params)
  if (!projections.complete) return []

  const sensitiveHeaders = new Set<string>()
  for (const projection of projections.values) {
    let projectedHeaders: Headers
    try {
      projectedHeaders = new Headers(tool.request.headers(projection.value))
    } catch {
      continue
    }
    headers.forEach((value, name) => {
      if (projectedHeaders.get(name) !== value) sensitiveHeaders.add(name)
    })
  }
  return [...sensitiveHeaders]
}

/**
 * Reads the caller's millisecond deadline from `params.timeout`, unless the tool declares a
 * `timeout` param of its own without {@link ToolConfig.timeoutParamIsDeadline}.
 */
export function readRequestedDeadline(
  tool: ExecutableToolConfig,
  params: Record<string, unknown>
): unknown {
  if (tool.params?.timeout && !tool.timeoutParamIsDeadline) return undefined
  return params.timeout
}

function formatToolRequest(
  tool: ToolConfig,
  params: Record<string, any>,
  registry: ResolvedSecretTraceRegistry | undefined
): PreparedToolRequest {
  const url = typeof tool.request.url === 'function' ? tool.request.url(params) : tool.request.url
  assertExternalRequestUrl(url)
  const method =
    typeof tool.request.method === 'function'
      ? tool.request.method(params)
      : params.method || tool.request.method || 'GET'
  const headers = new Headers(tool.request.headers ? tool.request.headers(params) : {})
  const hasBody = method !== 'GET' && method !== 'HEAD' && Boolean(tool.request.body)
  const bodyResult = tool.request.body ? tool.request.body(params) : undefined
  const contentType = headers.get('content-type')
  const isPreformattedContent =
    contentType === 'application/x-ndjson' || contentType === 'application/x-www-form-urlencoded'

  let body: string | undefined
  if (hasBody) {
    if (isPreformattedContent && typeof bodyResult === 'string') {
      body = bodyResult
    } else if (
      isPreformattedContent &&
      bodyResult &&
      typeof bodyResult === 'object' &&
      'body' in bodyResult
    ) {
      body = bodyResult.body as string
    } else {
      body = typeof bodyResult === 'string' ? bodyResult : JSON.stringify(bodyResult)
    }
  }

  const rawTimeout = readRequestedDeadline(tool, params)
  const timeout = rawTimeout != null ? Number(rawTimeout) : undefined
  const validTimeout =
    timeout != null && Number.isFinite(timeout) && timeout > 0
      ? Math.min(timeout, getMaxExecutionTimeout())
      : undefined
  const proxyUrl =
    typeof params.proxyUrl === 'string' && params.proxyUrl.trim()
      ? params.proxyUrl.trim()
      : undefined
  const configuredRedirectPolicy = tool.request.redirectPolicy?.(params)
  const redirectPolicy =
    configuredRedirectPolicy && !configuredRedirectPolicy.sendCredentialsOnCrossOriginRedirect
      ? {
          ...configuredRedirectPolicy,
          sensitiveHeaders: [
            ...(configuredRedirectPolicy.sensitiveHeaders ?? []),
            ...collectProvenanceSensitiveHeaders(tool, params, headers, registry),
          ],
        }
      : configuredRedirectPolicy

  const bodyEncoding = body ? tool.request.bodyEncoding?.(params) : undefined
  if (bodyEncoding) headers.set('Content-Encoding', bodyEncoding)

  return {
    url,
    method,
    headers,
    body,
    bodyEncoding,
    timeout: validTimeout,
    proxyUrl,
    stripAuthOnRedirect: tool.request.stripAuthOnRedirect,
    redirectPolicy,
  }
}

function assertExternalRequestUrl(url: string): void {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    throw new Error(EXTERNAL_REQUEST_URL_ERROR_MESSAGE)
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(EXTERNAL_REQUEST_URL_ERROR_MESSAGE)
  }
  assertNoDotPathSegments(url)
}

/**
 * The URL a tool's builder produces for these params after the same model-input
 * projection {@link prepareToolRequest} applies, validated as an external URL.
 * Skips headers, body, and the private-provenance refusals — for static checks
 * that only need the destination.
 */
export function prepareToolRequestUrl(tool: ToolConfig, params: Record<string, unknown>): string {
  const requestInput = projectToolModelInputParams(tool, params, undefined)
  const url =
    typeof tool.request.url === 'function' ? tool.request.url(requestInput) : tool.request.url
  assertExternalRequestUrl(url)
  return url
}

/** Materializes one external HTTP request after enforcing the model-input boundary. */
export function prepareToolRequest(
  tool: ToolConfig,
  params: Record<string, any>,
  registry?: ResolvedSecretTraceRegistry
): PreparedToolRequest {
  const modelInput = tool.request.modelInput
  const secretProvenance = tool.request.secretProvenance
  const hasPrivateModelInputProvenance =
    modelInput?.mode === 'private-provenance' ||
    (modelInput?.mode === 'project' && modelInput.privateInputPaths !== undefined)

  if (hasPrivateModelInputProvenance) {
    throw new Error(PRIVATE_MODEL_INPUT_EXTERNAL_URL_ERROR_MESSAGE)
  }
  if (secretProvenance) {
    throw new Error(PRIVATE_SECRET_PROVENANCE_EXTERNAL_URL_ERROR_MESSAGE)
  }

  const requestInput = projectToolModelInputParams(tool, params, registry)
  const request = formatToolRequest(tool, requestInput, registry)
  if (!request.headers.has('User-Agent')) request.headers.set('User-Agent', 'Sim')

  return request
}
