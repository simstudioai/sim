import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowCiRelationInput,
  ServiceNowCreateCiParams,
  ServiceNowCreateCiResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  isRecord,
  normalizeInstanceUrl,
  parseJsonObjectParam,
  parseServiceNowResponse,
  readRecord,
  readRecordArray,
  toRecordObject,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

type CiToolConfig = ToolConfig<ServiceNowCreateCiParams, ServiceNowCreateCiResponse>

/** `ciClass`, the CMDB class (table) path segment every CMDB Instance tool takes. */
export const ciClassParam: CiToolConfig['params'] = {
  ciClass: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description:
      'CMDB class (table) of the CI, e.g., cmdb_ci_linux_server. Read it from the sys_class_name field returned by Search ServiceNow Configuration Items.',
  },
}

/** `source`, which the CMDB Instance API requires on every write. */
export const ciSourceParam: CiToolConfig['params'] = {
  source: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description:
      'Entity that supplied the information, e.g., ServiceNow. Must be one of the choice values of the discovery_source field on cmdb_ci.',
  },
}

const relationDescription =
  'as a JSON array of {"target": "<sys_id of the related CI on cmdb_ci>", "type": "<sys_id of the relationship type on cmdb_rel_type>"}.'

/** Inbound and outbound relations to write; the CI being written is the parent. */
export const ciRelationParams: CiToolConfig['params'] = {
  inboundRelations: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: `Inbound relations to add, ${relationDescription}`,
  },
  outboundRelations: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: `Outbound relations to add, ${relationDescription}`,
  },
}

/** Builds `/api/now/cmdb/instance/{className}[/{sys_id}][/suffix]` from trimmed ids. */
export function buildCiUrl(
  params: { instanceUrl: string; ciClass?: string; sysId?: string },
  options: { sysId?: boolean; suffix?: string } = {}
): string {
  const baseUrl = normalizeInstanceUrl(params.instanceUrl)
  const ciClass = params.ciClass?.trim()
  if (!ciClass) throw new Error('A CMDB class name is required')
  let url = `${baseUrl}/api/now/cmdb/instance/${safeUrlPathSegment(ciClass, 'ciClass')}`
  if (options.sysId) {
    const sysId = params.sysId?.trim()
    if (!sysId) throw new Error('A configuration item sys_id is required')
    url += `/${safeUrlPathSegment(sysId, 'sysId')}`
  }
  return options.suffix ? `${url}${options.suffix}` : url
}

/** Returns the trimmed `source`, which every CMDB Instance write requires. */
export function requireCiSource(source: string | undefined): string {
  const value = source?.trim()
  if (!value) throw new Error('source is required (a discovery_source choice value)')
  return value
}

/**
 * Parses a relation list given as an array or its JSON text, checking each entry carries the
 * `target` and `type` sys_ids the API requires. Blank or empty becomes `undefined`.
 */
export function parseCiRelations(
  value: unknown,
  name: string
): ServiceNowCiRelationInput[] | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string' && !value.trim()) return undefined
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value
  if (!Array.isArray(parsed)) throw new Error(`${name} must be a JSON array`)
  if (parsed.length === 0) return undefined
  return parsed.map((entry, index) => {
    const target = isRecord(entry) && typeof entry.target === 'string' ? entry.target.trim() : ''
    const type = isRecord(entry) && typeof entry.type === 'string' ? entry.type.trim() : ''
    if (!target || !type) {
      throw new Error(`${name}[${index}] needs a target sys_id and a type sys_id`)
    }
    return { target, type }
  })
}

/** Reads the CI the CMDB Instance write endpoints answer with. */
export async function transformCiResponse(response: Response): Promise<ServiceNowCreateCiResponse> {
  const data = await parseServiceNowResponse(response)
  const result = toRecordObject(data.result)

  return {
    success: true,
    output: {
      attributes: readRecord(result, 'attributes'),
      inboundRelations: readRecordArray(result, 'inbound_relations'),
      outboundRelations: readRecordArray(result, 'outbound_relations'),
    },
  }
}

const relationItemOutput = {
  type: 'object',
  properties: {
    sys_id: {
      type: 'string',
      description: 'sys_id of the relationship record on cmdb_rel_ci',
    },
    target: {
      type: 'json',
      description: 'Related CI as {value (sys_id), display_value, link}',
    },
    type: {
      type: 'json',
      description: 'Relationship type as {value (sys_id), display_value, link}',
    },
  },
} as const

/** The CI the CMDB Instance write endpoints answer with. */
export const ciOutputs: CiToolConfig['outputs'] = {
  attributes: {
    type: 'json',
    description:
      'Attributes now on the CI record. The columns depend on the CMDB class, so the shape varies; reference fields are {value, display_value, link}.',
    nullable: true,
  },
  inboundRelations: {
    type: 'array',
    description: 'Inbound relations of the CI',
    items: relationItemOutput,
  },
  outboundRelations: {
    type: 'array',
    description: 'Outbound relations of the CI',
    items: relationItemOutput,
  },
}

export const createCiTool: CiToolConfig = {
  id: 'servicenow_create_ci',
  name: 'Create ServiceNow Configuration Item',
  description:
    'Create a single configuration item in a CMDB class through the CMDB Instance API, optionally with inbound and outbound relations. This writes the CMDB directly; use ServiceNow Identify and Reconcile CIs to match against identification rules first and avoid duplicates.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    ...ciClassParam,
    ...ciSourceParam,
    attributes: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'CI attributes as a JSON object of column names to values (e.g., {"name": "lnux999", "firewall_status": "Intranet"}). The available columns depend on the CMDB class; use Get ServiceNow CMDB Class to list them.',
    },
    ...ciRelationParams,
  },

  request: {
    url: (params) => buildCiUrl(params),
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const body: Record<string, unknown> = { source: requireCiSource(params.source) }
      const attributes = parseJsonObjectParam(params.attributes, 'attributes')
      const inbound = parseCiRelations(params.inboundRelations, 'inboundRelations')
      const outbound = parseCiRelations(params.outboundRelations, 'outboundRelations')
      if (attributes) body.attributes = attributes
      if (inbound) body.inbound_relations = inbound
      if (outbound) body.outbound_relations = outbound
      return body
    },
  },

  transformResponse: transformCiResponse,

  outputs: ciOutputs,
}
