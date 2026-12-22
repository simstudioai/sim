import { createLogger } from '@sim/logger'
import { toStringOrNull } from '@sim/utils/coerce'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike, toArray, toRecordOrNull } from '@sim/utils/object'
import { DEFAULT_EXECUTION_TIMEOUT_MS } from '@/lib/core/execution-limits'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseJsonWithLimit,
  readResponseTextWithLimit,
} from '@/lib/core/utils/stream-limits'
import {
  AUTODESK_DERIVATIVE_WORKFLOW_ID_PATTERN,
  AUTODESK_OAUTH,
  formatAutodeskError,
} from '@/tools/autodesk/shared'
import type {
  AutodeskManifest,
  AutodeskManifestDerivative,
  AutodeskModelDerivativeTranslateParams,
  AutodeskModelDerivativeTranslateResponse,
} from '@/tools/autodesk_model_derivative/types'
import { toModelDerivativeUrn } from '@/tools/autodesk_model_derivative/urn'
import {
  AUTODESK_MD_AUTH_PARAMS,
  AUTODESK_MD_DERIVATIVE_FORMAT_PARAM,
  AUTODESK_MD_URN_PARAM,
  derivativeFormatHeader,
  designPath,
  MANIFEST_OUTPUT_PROPERTIES,
  manifestErrors,
  mapManifest,
  modelDerivativeHeaders,
  modelDerivativeUrl,
  readOptionalJson,
} from '@/tools/autodesk_model_derivative/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const logger = createLogger('AutodeskModelDerivativeTranslate')

const OUTPUT_TYPES = ['svf2', 'svf', 'thumbnail', 'obj', 'stl', 'step', 'iges', 'ifc', 'dwg']
const DEFAULT_OUTPUT_TYPE = 'svf2'
const VIEWABLE_TYPES = new Set(['svf', 'svf2'])
const VIEW_TYPES = ['2d', '3d']
const THUMBNAIL_SIZES = [100, 200, 400]
const OBJ_UNITS = [
  'meter',
  'decimeter',
  'centimeter',
  'millimeter',
  'micrometer',
  'nanometer',
  'yard',
  'foot',
  'inch',
  'mil',
  'microinch',
]
const STEP_PROTOCOLS = ['203', '214', '242']
const IGES_SURFACE_TYPES = ['bounded', 'trimmed', 'wireframe']
const IGES_SHEET_TYPES = ['open', 'surface', 'shell', 'wireframe']
const IGES_SOLID_TYPES = ['solid', 'surface', 'wireframe']
const FILE_STRUCTURES = ['single', 'multiple']

const POLL_INITIAL_INTERVAL_MS = 5000
const POLL_MAX_INTERVAL_MS = 15_000
const MAX_POLL_TIME_MS = DEFAULT_EXECUTION_TIMEOUT_MS
/** A manifest can 404 for a moment right after the job is accepted. */
const MAX_MANIFEST_NOT_FOUND_POLLS = 3
const MAX_MANIFEST_BYTES = 10 * 1024 * 1024
const FINISHED_STATUSES = new Set(['success', 'failed', 'timeout'])

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== ''
}

function pick(value: unknown, allowed: readonly string[], label: string): string | undefined {
  if (!hasValue(value)) return undefined
  const text = String(value).trim()
  if (!allowed.includes(text)) throw new Error(`${label} must be one of ${allowed.join(', ')}`)
  return text
}

/** The requested output format; blank means SVF2. */
function outputTypeOf(value: unknown): string {
  return pick(value, OUTPUT_TYPES, 'Output format') ?? DEFAULT_OUTPUT_TYPE
}

/** `views` from a comma-separated list such as "2d,3d" or "3D"; defaults to both. */
function viewsOf(value: unknown): string[] {
  if (!hasValue(value)) return VIEW_TYPES
  const views = String(value)
    .split(',')
    .map((view) => view.trim().toLowerCase())
    .filter(Boolean)
  if (views.length === 0) return VIEW_TYPES
  const invalid = views.find((view) => !VIEW_TYPES.includes(view))
  if (invalid !== undefined) throw new Error('Views must be "2d,3d", "3d", or "2d"')
  return VIEW_TYPES.filter((view) => views.includes(view))
}

function toleranceOf(value: unknown): number | undefined {
  if (!hasValue(value)) return undefined
  const tolerance = Number(value)
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 1) {
    throw new Error('Tolerance must be a number from 0 to 1')
  }
  return tolerance
}

function parseJsonParam(value: unknown, label: string): unknown {
  if (!hasValue(value)) return undefined
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    throw new Error(`${label} must be valid JSON`)
  }
}

function objectIdsOf(value: unknown): number[] | undefined {
  const parsed = parseJsonParam(value, 'Object IDs')
  if (parsed === undefined) return undefined
  const ids = Array.isArray(parsed) ? parsed : [parsed]
  if (!ids.every((id) => Number.isInteger(Number(id)) && Number(id) >= -1)) {
    throw new Error('Object IDs must be whole numbers (use [-1] for the whole model)')
  }
  return ids.map(Number)
}

/** The `advanced` options for one output format, from the typed params plus any raw overrides. */
function advancedOptionsFor(
  outputType: string,
  params: AutodeskModelDerivativeTranslateParams
): Record<string, unknown> {
  const advanced: Record<string, unknown> = {}
  const set = (key: string, value: unknown) => {
    if (value !== undefined) advanced[key] = value
  }
  switch (outputType) {
    case 'thumbnail': {
      if (hasValue(params.thumbnailSize)) {
        const size = Number(params.thumbnailSize)
        if (!THUMBNAIL_SIZES.includes(size))
          throw new Error('Thumbnail size must be 100, 200, or 400')
        set('width', size)
        set('height', size)
      }
      break
    }
    case 'stl':
      set('format', pick(params.stlFormat, ['binary', 'ascii'], 'STL format'))
      if (typeof params.exportColor === 'boolean') set('exportColor', params.exportColor)
      set(
        'exportFileStructure',
        pick(params.exportFileStructure, FILE_STRUCTURES, 'File structure')
      )
      break
    case 'obj': {
      set(
        'exportFileStructure',
        pick(params.exportFileStructure, FILE_STRUCTURES, 'File structure')
      )
      set('unit', pick(params.unit, OBJ_UNITS, 'Unit'))
      const modelGuid = params.modelGuid?.trim()
      const objectIds = objectIdsOf(params.objectIds)
      if (Boolean(modelGuid) !== Boolean(objectIds)) {
        throw new Error(
          'Model GUID and object IDs must be given together to export part of a model'
        )
      }
      set('modelGuid', modelGuid || undefined)
      set('objectIds', objectIds)
      break
    }
    case 'step':
      set('applicationProtocol', pick(params.applicationProtocol, STEP_PROTOCOLS, 'Protocol'))
      set('tolerance', toleranceOf(params.tolerance))
      break
    case 'iges':
      set('tolerance', toleranceOf(params.tolerance))
      set('surfaceType', pick(params.surfaceType, IGES_SURFACE_TYPES, 'Surface type'))
      set('sheetType', pick(params.sheetType, IGES_SHEET_TYPES, 'Sheet type'))
      set('solidType', pick(params.solidType, IGES_SOLID_TYPES, 'Solid type'))
      break
    case 'ifc':
    case 'dwg':
      set('exportSettingName', params.exportSettingName?.trim() || undefined)
      break
  }
  const overrides = parseJsonParam(params.advancedOptions, 'Advanced options')
  if (overrides !== undefined) {
    if (!isRecordLike(overrides)) throw new Error('Advanced options must be a JSON object')
    Object.assign(advanced, overrides)
  }
  return advanced
}

/** The `JobPayload` for one output format. */
function buildTranslationJob(params: AutodeskModelDerivativeTranslateParams) {
  const outputType = outputTypeOf(params.outputType)
  const rootFilename = params.rootFilename?.trim()
  const compressedUrn = params.compressedUrn === true || Boolean(rootFilename)
  if (compressedUrn && !rootFilename) {
    throw new Error('Root file name is required for a zip source (the top-level model in the zip)')
  }

  const format: Record<string, unknown> = { type: outputType }
  if (VIEWABLE_TYPES.has(outputType)) {
    format.views = viewsOf(params.views)
  }
  const advanced = advancedOptionsFor(outputType, params)
  if (Object.keys(advanced).length > 0) format.advanced = advanced

  const misc: Record<string, unknown> = {}
  const workflow = params.webhookWorkflow?.trim()
  if (workflow) {
    if (!AUTODESK_DERIVATIVE_WORKFLOW_ID_PATTERN.test(workflow)) {
      throw new Error('Webhook workflow ID must be 1-36 letters, digits, or hyphens')
    }
    misc.workflow = workflow
    const attribute = parseJsonParam(params.webhookWorkflowAttribute, 'Webhook workflow attribute')
    if (attribute !== undefined) {
      if (!isRecordLike(attribute)) {
        throw new Error('Webhook workflow attribute must be a JSON object')
      }
      misc.workflowAttribute = attribute
    }
  }

  return {
    input: {
      urn: toModelDerivativeUrn(params.urn),
      ...(compressedUrn ? { compressedUrn: true, rootFilename } : {}),
      ...(params.checkReferences === true ? { checkReferences: true } : {}),
    },
    output: { formats: [format] },
    ...(Object.keys(misc).length > 0 ? { misc } : {}),
  }
}

async function fetchManifest(
  params: AutodeskModelDerivativeTranslateParams,
  signal?: AbortSignal
): Promise<{ status: number; manifest: AutodeskManifest | null; error?: string }> {
  const response = await outboundFetch(designPath(params.urn, '/manifest'), {
    method: 'GET',
    headers: modelDerivativeHeaders(params),
    signal,
  })
  if (!response.ok) {
    const text = await readResponseTextWithLimit(response, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label: 'Autodesk manifest error',
      signal,
    }).catch(() => '')
    let body: unknown = text
    try {
      body = JSON.parse(text)
    } catch {}
    return {
      status: response.status,
      manifest: null,
      error: formatAutodeskError(response.status, body),
    }
  }
  const data = await readResponseJsonWithLimit(response, {
    maxBytes: MAX_MANIFEST_BYTES,
    label: 'Autodesk manifest',
    signal,
  })
  return { status: response.status, manifest: mapManifest(data) }
}

function failureMessage(derivative: AutodeskManifestDerivative): string {
  const messages = manifestErrors(derivative)
    .filter((message) => message.message)
    .map((message) => (message.code ? `${message.code}: ${message.message}` : message.message))
  const detail = messages.length > 0 ? `: ${messages.slice(0, 3).join('; ')}` : ''
  return `Translation to ${derivative.outputType} ${derivative.status ?? 'failed'}${detail}`
}

/**
 * The manifest entry for the requested output format. A job that adds a format to a finished
 * manifest leaves the top-level status at success, so only this entry says whether it is done.
 */
function requestedDerivative(
  manifest: AutodeskManifest,
  outputType: string
): AutodeskManifestDerivative | undefined {
  return manifest.derivatives.find((derivative) => derivative.outputType === outputType)
}

/** Polls the manifest until the translation finishes, fails, or the run's time runs out. */
async function waitForTranslation(
  result: AutodeskModelDerivativeTranslateResponse,
  params: AutodeskModelDerivativeTranslateParams,
  context?: { signal?: AbortSignal }
): Promise<AutodeskModelDerivativeTranslateResponse> {
  if (!result.success || params.waitForCompletion !== true) return result
  const outputType = outputTypeOf(params.outputType)
  const signal = context?.signal
  const startedAt = Date.now()
  let attempt = 0
  let notFoundPolls = 0
  let manifest: AutodeskManifest | undefined
  try {
    while (Date.now() - startedAt < MAX_POLL_TIME_MS) {
      attempt += 1
      await interruptibleSleep(
        Math.min(POLL_INITIAL_INTERVAL_MS * attempt, POLL_MAX_INTERVAL_MS),
        signal
      )
      signal?.throwIfAborted()
      const polled = await fetchManifest(params, signal)
      if (!polled.manifest) {
        if (polled.status === 404 && notFoundPolls < MAX_MANIFEST_NOT_FOUND_POLLS) {
          notFoundPolls += 1
          continue
        }
        return { ...result, success: false, error: polled.error }
      }
      manifest = polled.manifest
      const derivative = requestedDerivative(manifest, outputType)
      if (!derivative?.status || !FINISHED_STATUSES.has(derivative.status)) continue
      if (derivative.status !== 'success') {
        return {
          ...result,
          output: { ...result.output, manifest },
          success: false,
          error:
            params.force === true
              ? failureMessage(derivative)
              : `${failureMessage(derivative)}. If this failure is left from an earlier run, translate again with Replace Existing Derivatives on.`,
        }
      }
      return { ...result, output: { ...result.output, manifest } }
    }
  } catch (error) {
    signal?.throwIfAborted()
    logger.warn('Polling the Model Derivative manifest failed', { error: getErrorMessage(error) })
    return {
      ...result,
      success: false,
      error: `Checking the translation status failed: ${getErrorMessage(error)}`,
    }
  }
  return {
    ...result,
    ...(manifest ? { output: { ...result.output, manifest } } : {}),
    success: false,
    error: `Translation did not finish within ${MAX_POLL_TIME_MS / 1000}s (last ${outputType} progress: ${(manifest && requestedDerivative(manifest, outputType)?.progress) ?? 'unknown'}). It keeps running: use Get Manifest to check on it.`,
  }
}

export const autodeskModelDerivativeTranslateTool: ToolConfig<
  AutodeskModelDerivativeTranslateParams,
  AutodeskModelDerivativeTranslateResponse
> = {
  id: 'autodesk_model_derivative_translate',
  name: 'Autodesk Model Derivative Translate',
  description:
    'Start a translation job that converts a design into a viewable (SVF2/SVF) or an export (thumbnail, OBJ, STL, STEP, IGES, IFC, DWG), optionally waiting until it finishes. Translations are rated: beyond the monthly free tier each one consumes Autodesk Flex tokens.',
  version: '1.0.0',
  effect: 'write',

  oauth: AUTODESK_OAUTH,

  params: {
    ...AUTODESK_MD_AUTH_PARAMS,
    urn: AUTODESK_MD_URN_PARAM,
    outputType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Output format: "svf2" (viewer, the default), "svf", "thumbnail", "obj", "stl", "step", "iges", "ifc", or "dwg". The source type limits the exports: OBJ, STL, STEP, and IGES need a mechanical CAD source (Inventor, Fusion, FBX; OBJ also takes SolidWorks, Creo, NX, Parasolid, and STEP), IFC needs Revit, and DWG needs Revit or Fusion. List Supported Formats gives the full map. Each translation beyond the free tier costs Autodesk Flex tokens',
    },
    views: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Views for svf/svf2: "2d,3d" (default), "3d", or "2d"',
    },
    thumbnailSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Thumbnail size in pixels: 100, 200, or 400',
    },
    stlFormat: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'STL encoding: "binary" (default) or "ascii"',
    },
    exportColor: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include color in a binary STL (default true)',
    },
    exportFileStructure: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'STL/OBJ output: "single" file (default) or "multiple" files, one per body',
    },
    unit: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'OBJ unit: meter, decimeter, centimeter, millimeter, micrometer, nanometer, yard, foot, inch, mil, or microinch',
    },
    modelGuid: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'OBJ only: model view GUID to export part of a model (needs Object IDs)',
    },
    objectIds: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'OBJ only: object IDs to export, e.g. [4, 5]; [-1] exports the whole model',
    },
    applicationProtocol: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'STEP application protocol: "203", "214" (default), or "242"',
    },
    tolerance: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'STEP/IGES tolerance, 0-1 (default 0.001)',
    },
    surfaceType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'IGES surface type: "bounded" (default), "trimmed", or "wireframe"',
    },
    sheetType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'IGES sheet type: "open", "surface" (default), "shell", or "wireframe"',
    },
    solidType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'IGES solid type: "solid" (default), "surface", or "wireframe"',
    },
    exportSettingName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'IFC/DWG: name of an export setting saved in the source Revit file',
    },
    advancedOptions: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Extra "advanced" options merged into the format, e.g. for svf2 from Revit {"generateMasterViews": true} or from IFC {"conversionMethod": "v4"}',
    },
    rootFilename: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'For a zip source: path of the top-level model inside the zip (e.g., "Assemblies/Main.iam")',
    },
    compressedUrn: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'The source is a zip (set automatically when Root File Name is given)',
    },
    checkReferences: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Resolve references registered for the top model with Specify References (not for zips)',
    },
    force: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Delete the existing manifest and every derivative, then translate again (x-ads-force). Otherwise only missing formats are generated',
    },
    derivativeFormat: AUTODESK_MD_DERIVATIVE_FORMAT_PARAM,
    webhookWorkflow: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        'Webhook workflow ID (up to 36 letters, digits, or hyphens) to notify when the job finishes',
    },
    webhookWorkflowAttribute: {
      type: 'json',
      required: false,
      visibility: 'user-only',
      description: 'JSON object (under 1 KB) echoed in the webhook payload',
    },
    waitForCompletion: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      default: false,
      description:
        'Poll the manifest until the requested output format finishes and return it; otherwise return as soon as the job is accepted',
    },
  },

  request: {
    url: () => modelDerivativeUrl('/job'),
    method: 'POST',
    headers: (params) =>
      modelDerivativeHeaders(params, {
        'Content-Type': 'application/json',
        ...(params.force === true ? { 'x-ads-force': 'true' } : {}),
        ...derivativeFormatHeader(params.derivativeFormat),
      }),
    body: (params) => buildTranslationJob(params),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response, params) => {
    const data = await readOptionalJson(response)
    return {
      success: true,
      output: {
        urn: toStringOrNull(data.urn) ?? (params ? toModelDerivativeUrn(params.urn) : ''),
        result: toStringOrNull(data.result),
        acceptedJobs: toRecordOrNull(data.acceptedJobs),
        registerKeys: toArray(data.registerKeys).filter(
          (key): key is string => typeof key === 'string'
        ),
        alreadyTranslated: response.status === 201,
      },
    }
  },

  postProcess: (result, params, _executeTool, context) =>
    waitForTranslation(result, params, context),

  outputs: {
    urn: {
      type: 'string',
      description:
        'Base64url URN of the source design, for the manifest, metadata, and download tools',
    },
    result: {
      type: 'string',
      description: 'Job result: "success" (accepted) or "created" (derivatives already existed)',
      nullable: true,
    },
    acceptedJobs: {
      type: 'json',
      description: 'The output section Autodesk accepted, echoed from the request',
      nullable: true,
    },
    registerKeys: {
      type: 'array',
      description: 'Registration keys Autodesk returned for the job, when present',
      items: { type: 'string' },
    },
    alreadyTranslated: {
      type: 'boolean',
      description:
        'True when the requested derivatives already existed, so nothing new was generated',
    },
    manifest: {
      type: 'object',
      description: 'Final manifest, when Wait for Completion is on',
      optional: true,
      properties: MANIFEST_OUTPUT_PROPERTIES,
    },
  },
}
