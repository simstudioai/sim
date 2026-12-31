import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_CREDENTIAL_REGION_PARAM,
  AUTODESK_REGION_PARAM,
  autodeskApiUrl,
  autodeskHeaders,
  resolveAutodeskRegion,
} from '@/tools/autodesk/shared'
import type {
  AutodeskManifest,
  AutodeskManifestDerivative,
  AutodeskManifestMessage,
  AutodeskManifestResource,
  AutodeskModelDerivativeObjectTreeParams,
  AutodeskModelObjectProperties,
} from '@/tools/autodesk_model_derivative/types'
import { toModelDerivativeUrn } from '@/tools/autodesk_model_derivative/urn'
import type { ToolConfig, ToolOutputProperty } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Values of the `x-ads-derivative-format` header. */
const DERIVATIVE_FORMATS = ['latest', 'fallback'] as const

/** Credential and region params every regional Model Derivative tool declares. */
export const AUTODESK_MD_AUTH_PARAMS = {
  accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
  credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
  region: {
    ...AUTODESK_REGION_PARAM,
    description: `${AUTODESK_REGION_PARAM.description} Use the region the model was translated in.`,
  },
} as const satisfies ToolConfig['params']

export const AUTODESK_MD_URN_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description:
    'The source design: its base64url Model Derivative URN, or a raw APS URN, which is encoded for you. For an Autodesk Docs (ACC, BIM 360, Fusion) file, use its version ID (version.id, urn:adsk.wipprod:fs.file:vf.…?version=N) or version.derivativesId, not the storage object ID. For an Object Storage file, use its objectId (urn:adsk.objects:os.object:<bucketKey>/<objectKey>)',
} as const satisfies ToolConfig['params'][string]

export const AUTODESK_MD_MODEL_GUID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description:
    'GUID of the model view, from List Model Views (e.g., "4f981e94-8241-4eaf-b08b-cd337c6b8b1f")',
} as const satisfies ToolConfig['params'][string]

export const AUTODESK_MD_DERIVATIVE_FORMAT_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-only',
  description:
    'x-ads-derivative-format: "latest" (default) or "fallback". Only matters for BIM 360/ACC designs with legacy SVF derivatives; use the same value as the translation',
} as const satisfies ToolConfig['params'][string]

/** Switches shared by the object tree and all-properties reads. */
export const METADATA_READ_PARAMS = {
  forceReparse: {
    type: 'boolean',
    required: false,
    visibility: 'user-only',
    description:
      'Make Autodesk parse the property data again (x-ads-force), e.g. after an earlier extraction failed',
  },
} as const satisfies ToolConfig['params']

/** The in-process input for an object tree or all-properties read. */
export function metadataReadInput(params: AutodeskModelDerivativeObjectTreeParams) {
  return {
    accessToken: params.accessToken,
    region: params.region,
    credentialRegion: params.credentialRegion,
    urn: params.urn,
    modelGuid: params.modelGuid,
    objectId: params.objectId,
    forceReparse: params.forceReparse,
    derivativeFormat: params.derivativeFormat,
  }
}

/** `https://developer.api.autodesk.com/modelderivative/v2/designdata` plus a path. */
export function modelDerivativeUrl(path: string): string {
  return autodeskApiUrl(`/modelderivative/v2/designdata${path}`)
}

/** `/{urn}` path prefix for a design, from either an encoded URN or a raw object ID. */
export function designPath(urn: string, suffix = ''): string {
  return modelDerivativeUrl(`/${safeUrlPathSegment(toModelDerivativeUrn(urn), 'urn')}${suffix}`)
}

/** Request headers with the Model Derivative `region` header. */
export function modelDerivativeHeaders(
  params: { accessToken: string; region?: string; credentialRegion?: string },
  extra: Record<string, string> = {}
): Record<string, string> {
  return {
    ...autodeskHeaders({
      accessToken: params.accessToken,
      region: resolveAutodeskRegion(params.region, params.credentialRegion),
    }),
    ...extra,
  }
}

/** The `x-ads-derivative-format` header when one was chosen. */
export function derivativeFormatHeader(value: unknown): Record<string, string> {
  const format = typeof value === 'string' ? value.trim() : ''
  if (!format) return {}
  if (!(DERIVATIVE_FORMATS as readonly string[]).includes(format)) {
    throw new Error('Derivative format must be "latest" or "fallback"')
  }
  return { 'x-ads-derivative-format': format }
}

/** Manifest booleans arrive as the strings "true"/"false". */
function manifestFlag(value: unknown): boolean {
  return value === true || value === 'true'
}

/**
 * A manifest message array is a template and its arguments (`["The file: {0} is empty.", "A5.svf"]`):
 * fills each `{n}` from argument n, then appends any argument the template did not use.
 */
function formatManifestMessage(parts: unknown[]): string {
  const [template = '', ...args] = parts.filter((part): part is string => typeof part === 'string')
  const used = new Set<number>()
  const filled = template.replace(/\{(\d+)\}/g, (placeholder, index: string) => {
    const position = Number(index)
    const arg = args[position]
    if (arg === undefined) return placeholder
    used.add(position)
    return arg
  })
  return [filled, ...args.filter((_, position) => !used.has(position))].join('\n')
}

function mapMessage(value: unknown): AutodeskManifestMessage {
  const message = toRecord(value)
  const text = Array.isArray(message.message)
    ? formatManifestMessage(message.message)
    : toStringOrNull(message.message)
  return {
    type: toStringOrNull(message.type),
    code: toStringOrNull(message.code),
    message: text,
  }
}

/** Every manifest resource that has a derivative URN, depth first, tagged with its output type. */
function collectResources(
  nodes: unknown,
  outputType: string | null,
  into: AutodeskManifestResource[]
): void {
  for (const node of toArray(nodes)) {
    const resource = toRecord(node)
    const urn = toStringOrNull(resource.urn)
    if (urn) {
      const resolution = Array.isArray(resource.resolution)
        ? resource.resolution.filter((value): value is number => Number.isInteger(value))
        : []
      into.push({
        guid: toStringOrNull(resource.guid),
        type: toStringOrNull(resource.type),
        role: toStringOrNull(resource.role),
        mime: toStringOrNull(resource.mime),
        name: toStringOrNull(resource.name),
        urn,
        status: toStringOrNull(resource.status),
        outputType,
        resolution: resolution.length > 0 ? resolution : null,
        viewableID: toStringOrNull(resource.viewableID),
      })
    }
    collectResources(resource.children, outputType, into)
  }
}

/**
 * Error messages on a manifest derivative and every node below it, depth first. Autodesk often
 * puts a failed translation's error on a child node and only a warning on the derivative itself.
 */
export function manifestErrors(derivative: AutodeskManifestDerivative): AutodeskManifestMessage[] {
  const errors = derivative.messages.filter((message) => message.type === 'error')
  const visit = (nodes: unknown) => {
    for (const node of toArray(nodes)) {
      const record = toRecord(node)
      for (const message of toArray(record.messages).map(mapMessage)) {
        if (message.type === 'error') errors.push(message)
      }
      visit(record.children)
    }
  }
  visit(derivative.children)
  return errors
}

function mapDerivative(value: unknown): AutodeskManifestDerivative {
  const derivative = toRecord(value)
  return {
    name: toStringOrNull(derivative.name),
    outputType: toStringOrNull(derivative.outputType),
    status: toStringOrNull(derivative.status),
    progress: toStringOrNull(derivative.progress),
    hasThumbnail: manifestFlag(derivative.hasThumbnail),
    messages: toArray(derivative.messages).map(mapMessage),
    properties: toRecordOrNull(derivative.properties),
    children: toArray(derivative.children),
  }
}

export function mapManifest(value: unknown): AutodeskManifest {
  const manifest = toRecord(value)
  const derivatives = toArray(manifest.derivatives).map(mapDerivative)
  const resources: AutodeskManifestResource[] = []
  for (const derivative of derivatives) {
    collectResources(derivative.children, derivative.outputType, resources)
  }
  return {
    urn: toStringOrNull(manifest.urn),
    status: toStringOrNull(manifest.status),
    progress: toStringOrNull(manifest.progress),
    hasThumbnail: manifestFlag(manifest.hasThumbnail),
    region: toStringOrNull(manifest.region),
    version: toStringOrNull(manifest.version),
    derivatives,
    resources,
  }
}

/** Maps one entry of a Model Derivative `PropertiesData.collection`. */
export function mapObjectProperties(value: unknown): AutodeskModelObjectProperties {
  const entry = toRecord(value)
  return {
    objectid: typeof entry.objectid === 'number' ? entry.objectid : null,
    name: toStringOrNull(entry.name),
    externalId: toStringOrNull(entry.externalId),
    properties: toRecord(entry.properties),
  }
}

/** Reads a JSON body that may be empty (Model Derivative's 201 job response can be). */
export async function readOptionalJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  if (!text.trim()) return {}
  try {
    return toRecord(JSON.parse(text))
  } catch {
    return {}
  }
}

const MANIFEST_MESSAGE_PROPERTIES = {
  type: { type: 'string', description: 'Message type: warning or error', nullable: true },
  code: { type: 'string', description: 'Message code', nullable: true },
  message: { type: 'string', description: 'Message text', nullable: true },
} as const satisfies Record<string, ToolOutputProperty>

const MANIFEST_RESOURCE_PROPERTIES = {
  guid: { type: 'string', description: 'Resource GUID', nullable: true },
  type: {
    type: 'string',
    description: 'Resource type (e.g., resource, geometry, view)',
    nullable: true,
  },
  role: {
    type: 'string',
    description:
      'Resource role, case as returned (e.g., 3d, 2d, graphics, thumbnail, OBJ, Autodesk.CloudPlatform.PropertyDatabase)',
    nullable: true,
  },
  mime: { type: 'string', description: 'MIME type of the resource', nullable: true },
  name: { type: 'string', description: 'Resource name', nullable: true },
  urn: {
    type: 'string',
    description: 'Derivative URN: pass to Download Derivative to fetch the file',
  },
  status: { type: 'string', description: 'Resource status', nullable: true },
  outputType: {
    type: 'string',
    description: 'Output type of the derivative the resource belongs to (e.g., obj, svf2)',
    nullable: true,
  },
  resolution: {
    type: 'array',
    description: 'Thumbnail resources only: [width, height] in pixels',
    items: { type: 'number' },
    nullable: true,
  },
  viewableID: {
    type: 'string',
    description: 'ID of the viewable the resource belongs to, when it has one',
    nullable: true,
  },
} as const satisfies Record<string, ToolOutputProperty>

export const MANIFEST_OUTPUT_PROPERTIES = {
  urn: { type: 'string', description: 'URN of the source design', nullable: true },
  status: {
    type: 'string',
    description: 'Overall status: pending, inprogress, success, failed, or timeout',
    nullable: true,
  },
  progress: {
    type: 'string',
    description: 'Overall progress (e.g., "50% complete" or "complete")',
    nullable: true,
  },
  hasThumbnail: { type: 'boolean', description: 'Whether a thumbnail is available' },
  region: {
    type: 'string',
    description: 'Data center the derivatives are stored in',
    nullable: true,
  },
  version: { type: 'string', description: 'Manifest version', nullable: true },
  derivatives: {
    type: 'array',
    description: 'One entry per requested output format',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Source file name', nullable: true },
        outputType: {
          type: 'string',
          description: 'Output format (e.g., svf2, obj, thumbnail)',
          nullable: true,
        },
        status: {
          type: 'string',
          description: 'pending, inprogress, success, failed, or timeout',
          nullable: true,
        },
        progress: { type: 'string', description: 'Progress of this output', nullable: true },
        hasThumbnail: { type: 'boolean', description: 'Whether this output has a thumbnail' },
        messages: {
          type: 'array',
          description: 'Warnings and errors reported for this output',
          items: { type: 'object', properties: MANIFEST_MESSAGE_PROPERTIES },
        },
        properties: {
          type: 'json',
          description: 'Source metadata reported for Revit, Navisworks, and DWG files',
          nullable: true,
        },
        children: {
          type: 'json',
          description: 'Nested manifest resources (views, geometry, property databases)',
        },
      },
    },
  },
  resources: {
    type: 'array',
    description: 'Every derivative resource that has a URN, flattened from the manifest tree',
    items: { type: 'object', properties: MANIFEST_RESOURCE_PROPERTIES },
  },
} as const satisfies Record<string, ToolOutputProperty>

export const OBJECT_PROPERTIES_ITEM = {
  type: 'object',
  properties: {
    objectid: {
      type: 'number',
      description: 'Object ID within this translation (changes when the model is re-translated)',
      nullable: true,
    },
    name: { type: 'string', description: 'Object name', nullable: true },
    externalId: {
      type: 'string',
      description: 'Persistent ID from the source design (e.g., the Revit UniqueId)',
      nullable: true,
    },
    properties: {
      type: 'json',
      description:
        'Properties grouped by category (e.g., {"Dimensions": {"Width": "600 mm"}}); values are strings',
    },
  },
} as const satisfies ToolOutputProperty['items']
