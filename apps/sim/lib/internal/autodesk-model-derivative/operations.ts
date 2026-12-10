import { toBooleanFromInput, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike, toArray, toRecord } from '@sim/utils/object'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import type {
  AutodeskDownloadDerivativeInput,
  AutodeskObjectTreeInput,
  AutodeskQueryPropertiesInput,
} from '@/lib/internal/autodesk-model-derivative/schema'
import {
  type AutodeskJsonResult,
  AutodeskOperationError,
  autodeskJsonRequest,
  readStorageDownload,
  storageRequest,
} from '@/lib/internal/autodesk-oss/client'
import {
  createInternalToolFileResult,
  type InternalToolFileResult,
} from '@/lib/internal/tool-operations/file-result'
import { MAX_FILE_SIZE } from '@/lib/uploads/utils/validation'
import { formatAutodeskError } from '@/tools/autodesk/shared'
import {
  derivativeFormatHeader,
  designPath,
  mapObjectProperties,
  modelDerivativeHeaders,
} from '@/tools/autodesk_model_derivative/utils'
import { safeUrlPathSegment } from '@/tools/url-path'

/**
 * Metadata reads answer 202 while Autodesk extracts the data. These bound how long one tool call
 * keeps asking before handing the wait back to the caller.
 */
const PROCESSING_POLL_INITIAL_MS = 2000
const PROCESSING_POLL_MAX_MS = 10_000
const PROCESSING_MAX_WAIT_MS = 120_000

const QUERY_OPERATORS = ['$in', '$prefix', '$eq', '$between', '$le', '$ge', '$contains']
const QUERY_PAYLOADS = ['text', 'unit']
const DEFAULT_QUERY_FIELDS = ['objectid', 'name', 'externalId', 'properties']
const SVF2_UNDOWNLOADABLE_ROLES = new Set(['3d', 'graphics'])
const CLOUDFRONT_COOKIE_PREFIX = 'CloudFront-'

interface AutodeskModelDerivativeOperationContext {
  signal?: AbortSignal
}

const TOO_LARGE_HINT =
  'Turn on Force Get to fetch data over 20 MB (up to 800 MB), set an Object ID to read one branch, or use Query Properties to page through the results.'

function metadataErrorMessage(status: number, body: unknown): string {
  const base = formatAutodeskError(status, body)
  if (status === 413) return `${base} The data is larger than 20 MB. ${TOO_LARGE_HINT}`
  if (status === 404 && /failed to query/i.test(base)) {
    return `${base} For a very large model, retry with Force Reparse turned on.`
  }
  return base
}

/** Repeats a metadata request while Autodesk answers 202 (still extracting), within a bound. */
async function requestUntilReady(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  label: string,
  signal?: AbortSignal
): Promise<AutodeskJsonResult> {
  const startedAt = Date.now()
  for (let attempt = 1; ; attempt += 1) {
    let result: AutodeskJsonResult
    try {
      result = await autodeskJsonRequest(url, init, {
        label,
        signal,
        onError: metadataErrorMessage,
      })
    } catch (error) {
      if (isPayloadSizeLimitError(error)) {
        throw new AutodeskOperationError(
          `${label} is too large to return in one tool result. ${TOO_LARGE_HINT}`,
          413
        )
      }
      throw error
    }
    if (result.status !== 202) return result
    const delay = Math.min(PROCESSING_POLL_INITIAL_MS * attempt, PROCESSING_POLL_MAX_MS)
    if (Date.now() - startedAt + delay > PROCESSING_MAX_WAIT_MS) {
      throw new AutodeskOperationError(
        `Autodesk is still extracting this model's data after ${PROCESSING_MAX_WAIT_MS / 1000}s. Run the step again in a few minutes.`,
        503
      )
    }
    await interruptibleSleep(delay, signal)
    signal?.throwIfAborted()
  }
}

function objectIdParam(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const id = Number(value)
  if (!Number.isInteger(id) || id < 0)
    throw new AutodeskOperationError('Object ID must be a whole number', 400)
  return id
}

function metadataUrl(input: AutodeskObjectTreeInput, suffix: string): string {
  const url = new URL(
    designPath(input.urn, `/metadata/${safeUrlPathSegment(input.modelGuid, 'modelGuid')}${suffix}`)
  )
  if (toBooleanFromInput(input.forceGet) === true) url.searchParams.set('forceget', 'true')
  const objectId = objectIdParam(input.objectId)
  if (objectId !== undefined) url.searchParams.set('objectid', String(objectId))
  return url.toString()
}

function metadataHeaders(input: AutodeskObjectTreeInput): Record<string, string> {
  return modelDerivativeHeaders(
    {
      accessToken: input.accessToken,
      region: input.region ?? undefined,
      credentialRegion: input.credentialRegion ?? undefined,
    },
    {
      ...(toBooleanFromInput(input.forceReparse) === true ? { 'x-ads-force': 'true' } : {}),
      ...derivativeFormatHeader(input.derivativeFormat),
    }
  )
}

/**
 * The object hierarchy of a model view.
 *
 * @see https://aps.autodesk.com/en/docs/model-derivative/v2/reference/http/metadata/urn-metadata-guid-GET/
 */
export async function getAutodeskObjectTree(
  input: AutodeskObjectTreeInput,
  context: AutodeskModelDerivativeOperationContext
) {
  const result = await requestUntilReady(
    metadataUrl(input, ''),
    { method: 'GET', headers: metadataHeaders(input) },
    'Autodesk object tree',
    context.signal
  )
  return {
    success: true as const,
    output: { objects: toArray(toRecord(toRecord(result.data).data).objects) },
  }
}

/**
 * Every property of every object in a model view (or of one object).
 *
 * @see https://aps.autodesk.com/en/docs/model-derivative/v2/reference/http/metadata/urn-metadata-guid-properties-GET/
 */
export async function getAutodeskProperties(
  input: AutodeskObjectTreeInput,
  context: AutodeskModelDerivativeOperationContext
) {
  const result = await requestUntilReady(
    metadataUrl(input, '/properties'),
    { method: 'GET', headers: metadataHeaders(input) },
    'Autodesk properties',
    context.signal
  )
  const collection = toArray(toRecord(toRecord(result.data).data).collection).map(
    mapObjectProperties
  )
  return { success: true as const, output: { collection } }
}

function parseJsonValue(value: unknown, label: string): unknown {
  if (typeof value !== 'string') return value
  const text = value.trim()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw new AutodeskOperationError(`${label} must be valid JSON`, 400)
  }
}

function queryOf(value: unknown): Record<string, unknown> {
  const query = parseJsonValue(value, 'Query')
  const keys = isRecordLike(query) ? Object.keys(query) : []
  if (!isRecordLike(query) || keys.length !== 1 || !QUERY_OPERATORS.includes(keys[0])) {
    throw new AutodeskOperationError(
      `Query must be a JSON object with exactly one operator (${QUERY_OPERATORS.join(', ')}), e.g. {"$prefix": ["name", "Wall"]}`,
      400
    )
  }
  const operands = query[keys[0]]
  if (!Array.isArray(operands) || operands.length < 2 || typeof operands[0] !== 'string') {
    throw new AutodeskOperationError(
      'The query operator takes an array whose first element is the attribute or property path, e.g. ["properties.Dimensions.Width", 0.6]',
      400
    )
  }
  return query
}

function fieldsOf(value: unknown): string[] {
  const parsed =
    typeof value === 'string' && !value.trim().startsWith('[')
      ? value.split(',')
      : parseJsonValue(value, 'Fields')
  if (parsed === undefined || parsed === null) return DEFAULT_QUERY_FIELDS
  if (!Array.isArray(parsed) || !parsed.every((field) => typeof field === 'string')) {
    throw new AutodeskOperationError('Fields must be a list of field names', 400)
  }
  const fields = parsed.map((field) => field.trim()).filter(Boolean)
  return fields.length > 0 ? fields : DEFAULT_QUERY_FIELDS
}

function boundedInteger(value: unknown, fallback: number, min: number, max: number, label: string) {
  if (value === undefined || value === null || value === '') return fallback
  const number = Number(value)
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new AutodeskOperationError(`${label} must be a whole number from ${min} to ${max}`, 400)
  }
  return number
}

/**
 * Properties of the objects matching a query, one page at a time.
 *
 * @see https://aps.autodesk.com/en/docs/model-derivative/v2/reference/http/metadata/urn-metadata-guid-properties-query-POST/
 */
export async function queryAutodeskProperties(
  input: AutodeskQueryPropertiesInput,
  context: AutodeskModelDerivativeOperationContext
) {
  const payload = input.payload?.trim() || 'text'
  if (!QUERY_PAYLOADS.includes(payload)) {
    throw new AutodeskOperationError('Payload must be "text" or "unit"', 400)
  }
  const offset = boundedInteger(input.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'Offset')
  const limit = boundedInteger(input.limit, 20, 1, 1000, 'Limit')
  const body = {
    query: queryOf(input.query),
    fields: fieldsOf(input.fields),
    pagination: { offset, limit },
    payload,
  }
  const result = await requestUntilReady(
    designPath(
      input.urn,
      `/metadata/${safeUrlPathSegment(input.modelGuid, 'modelGuid')}/properties:query`
    ),
    {
      method: 'POST',
      headers: modelDerivativeHeaders(
        {
          accessToken: input.accessToken,
          region: input.region ?? undefined,
          credentialRegion: input.credentialRegion ?? undefined,
        },
        { 'Content-Type': 'application/json', ...derivativeFormatHeader(input.derivativeFormat) }
      ),
      body: JSON.stringify(body),
    },
    'Autodesk property query',
    context.signal
  )
  const data = toRecord(result.data)
  const pagination = toRecord(data.pagination)
  const page = {
    limit: toNumberOrNull(pagination.limit),
    offset: toNumberOrNull(pagination.offset),
    totalResults: toNumberOrNull(pagination.totalResults),
  }
  const pageOffset = page.offset ?? offset
  const pageLimit = page.limit ?? limit
  const nextOffset =
    page.totalResults !== null && pageOffset + pageLimit < page.totalResults
      ? pageOffset + pageLimit
      : null
  return {
    success: true as const,
    output: {
      collection: toArray(toRecord(data.data).collection).map(mapObjectProperties),
      pagination: page,
      nextOffset,
    },
  }
}

interface ManifestMatch {
  outputType: string | null
  undownloadable: boolean
}

/** Finds a derivative URN in the manifest tree, noting whether it is 3D SVF2 content. */
function findDerivative(manifest: unknown, derivativeUrn: string): ManifestMatch | null {
  const visit = (
    nodes: unknown,
    outputType: string | null,
    inside3d: boolean
  ): ManifestMatch | null => {
    for (const node of toArray(nodes)) {
      const resource = toRecord(node)
      const role = toStringOrNull(resource.role)
      const is3d = inside3d || role === '3d'
      if (toStringOrNull(resource.urn) === derivativeUrn) {
        return {
          outputType,
          undownloadable:
            outputType === 'svf2' &&
            (is3d || (role !== null && SVF2_UNDOWNLOADABLE_ROLES.has(role))),
        }
      }
      const nested = visit(resource.children, outputType, is3d)
      if (nested) return nested
    }
    return null
  }
  for (const entry of toArray(toRecord(manifest).derivatives)) {
    const derivative = toRecord(entry)
    const match = visit(derivative.children, toStringOrNull(derivative.outputType), false)
    if (match) return match
  }
  return null
}

function cloudFrontCookie(setCookies: string[]): string {
  const pairs = setCookies
    .map((cookie) => cookie.split(';', 1)[0]?.trim() ?? '')
    .filter((pair) => pair.startsWith(CLOUDFRONT_COOKIE_PREFIX) && pair.includes('='))
  if (pairs.length === 0) {
    throw new AutodeskOperationError(
      'Autodesk did not return download cookies for this derivative',
      502
    )
  }
  return pairs.join('; ')
}

function derivativeFileName(derivativeUrn: string): string {
  const segments = derivativeUrn.split('/').filter(Boolean)
  const last = segments[segments.length - 1] ?? ''
  return last && !last.startsWith('urn:') ? last : 'derivative'
}

/**
 * Downloads one derivative file (an OBJ, STL, STEP, PDF, property database, ...) into a Sim file:
 * check the manifest so 3D SVF2 content (which Autodesk does not allow downloading) is refused
 * up front, fetch signed CloudFront cookies, then GET the CDN URL with them.
 *
 * @see https://aps.autodesk.com/en/docs/model-derivative/v2/reference/http/derivatives/urn-manifest-derivativeUrn-signedcookies-GET/
 */
export async function downloadAutodeskDerivative(
  input: AutodeskDownloadDerivativeInput,
  context: AutodeskModelDerivativeOperationContext
): Promise<InternalToolFileResult> {
  const derivativeUrn = input.derivativeUrn.trim()
  const headers = modelDerivativeHeaders({
    accessToken: input.accessToken,
    region: input.region ?? undefined,
    credentialRegion: input.credentialRegion ?? undefined,
  })

  const manifest = await autodeskJsonRequest(
    designPath(input.urn, '/manifest'),
    { method: 'GET', headers },
    { label: 'Autodesk manifest', signal: context.signal }
  )
  const match = findDerivative(manifest.data, derivativeUrn)
  if (match?.undownloadable) {
    throw new AutodeskOperationError(
      'Autodesk does not allow downloading 3D SVF2 derivatives. Translate to a file format such as OBJ, STL, STEP, or IFC and download that derivative instead.',
      400
    )
  }

  const signedUrl = new URL(
    designPath(
      input.urn,
      `/manifest/${safeUrlPathSegment(derivativeUrn, 'derivativeUrn', { allowSeparators: true })}/signedcookies`
    )
  )
  const signed = await autodeskJsonRequest(
    signedUrl.toString(),
    { method: 'GET', headers },
    { label: 'Autodesk derivative download URL', signal: context.signal }
  )
  const data = toRecord(signed.data)
  const url = toStringOrNull(data.url)
  if (!url)
    throw new AutodeskOperationError('Autodesk did not return a derivative download URL', 502)
  const size = toNumberOrNull(data.size)
  if (size !== null && size > MAX_FILE_SIZE) {
    throw new AutodeskOperationError(
      `Derivative is ${size} bytes, over the ${MAX_FILE_SIZE / (1024 * 1024)} MB download limit`,
      413
    )
  }

  const response = await storageRequest(
    url,
    {
      method: 'GET',
      headers: { Cookie: cloudFrontCookie(signed.headers.getSetCookie()) },
      maxResponseBytes: MAX_FILE_SIZE,
    },
    'derivative download URL',
    context.signal
  )
  const buffer = await readStorageDownload(response, {
    maxBytes: MAX_FILE_SIZE,
    label: 'Autodesk derivative download',
    signal: context.signal,
  })
  return createInternalToolFileResult(
    {
      buffer,
      name: input.fileName?.trim() || derivativeFileName(derivativeUrn),
      mimeType:
        toStringOrNull(data['content-type']) ||
        response.headers.get('content-type') ||
        'application/octet-stream',
    },
    (file) => ({ success: true, output: { file } })
  )
}
