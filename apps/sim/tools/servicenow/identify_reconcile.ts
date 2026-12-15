import { toNumberOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowIdentifyReconcileParams,
  ServiceNowIdentifyReconcileResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseJsonObjectParam,
  parseServiceNowResponse,
  readRecordArray,
  readString,
  toRecordObject,
  withQueryString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

type IdentifyReconcileToolConfig = ToolConfig<
  ServiceNowIdentifyReconcileParams,
  ServiceNowIdentifyReconcileResponse
>

/** Inputs shared by the commit and simulate Identification and Reconciliation endpoints. */
export const identifyReconcileParams: IdentifyReconcileToolConfig['params'] = {
  ...authParams,
  payload: {
    type: 'json',
    required: true,
    visibility: 'user-or-llm',
    description:
      'The IRE payload as a JSON object: {"items": [{"className": "cmdb_ci_linux_server", "values": {"name": "lnux101", "ip_address": "10.11.12.173"}, "lookup": [...], "related": [...]}], "relations": [{"parent": 0, "child": 1, "type": "IP Connection::IP Connection"}], "referenceItems": [...]}. "items" is required; each item needs a className. Relations reference items by index (parent/child) or by internal_id (parent_id/child_id).',
  },
  dataSource: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Source of the CI information (sysparm_data_source), e.g. ServiceNow. Must be one of the choice values of the discovery_source field on cmdb_ci.',
  },
}

/** Builds the endpoint URL with the optional `sysparm_data_source`. */
export function buildIdentifyReconcileUrl(
  params: ServiceNowIdentifyReconcileParams,
  path: string
): string {
  const baseUrl = normalizeInstanceUrl(params.instanceUrl)
  const searchParams = new URLSearchParams()
  const dataSource = params.dataSource?.trim()
  if (dataSource) searchParams.append('sysparm_data_source', dataSource)
  return withQueryString(`${baseUrl}${path}`, searchParams)
}

/**
 * Parses the IRE payload, accepting an object or its JSON text, and checks it carries the
 * required `items` array.
 */
export function buildIdentifyReconcileBody(
  params: ServiceNowIdentifyReconcileParams
): Record<string, unknown> {
  const payload = parseJsonObjectParam(params.payload, 'payload')
  if (!Array.isArray(payload?.items) || payload.items.length === 0) {
    throw new Error('payload must be a JSON object with a non-empty "items" array of CIs')
  }
  return payload
}

export async function transformIdentifyReconcileResponse(
  response: Response
): Promise<ServiceNowIdentifyReconcileResponse> {
  const data = await parseServiceNowResponse(response)
  const result = toRecordObject(data.result)
  const items = readRecordArray(result, 'items')
  const relations = readRecordArray(result, 'relations')
  const additionalCommittedItems = readRecordArray(result, 'additionalCommittedItems')
  const additionalCommittedRelations = readRecordArray(result, 'additionalCommittedRelations')
  // A CI the engine rejects still answers HTTP 200, so the per-entry counts are the only signal.
  const errorCount = [
    ...items,
    ...relations,
    ...additionalCommittedItems,
    ...additionalCommittedRelations,
  ].reduce((sum, entry) => sum + (toNumberOrNull(entry.errorCount) ?? 0), 0)

  return {
    success: true,
    output: {
      items,
      relations,
      additionalCommittedItems,
      additionalCommittedRelations,
      errorCount,
      logContextId: readString(result, 'logContextId'),
    },
  }
}

const messageListOutput = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      error: { type: 'string', description: 'Type of error or warning' },
      message: { type: 'string', description: 'Error or warning message' },
    },
  },
} as const

const processedEntryProperties = {
  className: { type: 'string', description: 'sys_class_name of the record' },
  operation: {
    type: 'string',
    description:
      'Operation performed, e.g. INSERT, UPDATE, NO_CHANGE, DELETE, UPDATE_WITH_UPGRADE, UPDATE_WITH_DOWNGRADE, UPDATE_WITH_SWITCH, INSERT_AS_INCOMPLETE, INSERT_AS_PARTIAL',
  },
  errorCount: { type: 'number', description: 'Number of errors encountered' },
  errors: { ...messageListOutput, description: 'Errors encountered, each {error, message}' },
  warnings: { ...messageListOutput, description: 'Warnings encountered, each {error, message}' },
  inputIndices: {
    type: 'array',
    description: 'Indexes of the request entries this result corresponds to',
  },
  mergedPayloadIds: {
    type: 'array',
    description: 'sys_ids of partial payloads merged while processing this entry',
  },
} as const

const identifiedItemProperties = {
  ...processedEntryProperties,
  sysId: {
    type: 'string',
    description: 'sys_id found through identification, or "Unknown" when identification failed',
  },
  identifierEntrySysId: {
    type: 'string',
    description: 'sys_id of the identifier rule used, or "Unknown" when identification failed',
  },
  identificationAttempts: {
    type: 'array',
    description:
      'Identification attempts, each {identifierName, attemptResult (MATCHED, MULTI_MATCH, NO_MATCH, SKIPPED), attributes, searchOnTable, hybridEntryCiAttributes}',
  },
} as const

/** Outputs shared by the commit and simulate Identification and Reconciliation endpoints. */
export const identifyReconcileOutputs: IdentifyReconcileToolConfig['outputs'] = {
  items: {
    type: 'array',
    description: 'One result per CI in the payload items array',
    items: {
      type: 'object',
      properties: {
        ...identifiedItemProperties,
        relatedItems: {
          type: 'array',
          description:
            'Lookup items from items.lookup, each {className, sysId, inputIndices: [{mainIndex, subIndex}]}',
        },
        relatedSysIds: {
          type: 'array',
          description: 'sys_ids of the lookup items, null where none was identified',
        },
        additionalRelatedItems: {
          type: 'array',
          description: 'Related lookup CIs taken from the CMDB IRE partial payloads table',
        },
        info: {
          type: 'array',
          description:
            'Skipped reclassifications, each {code (SKIPPED_CLASS_SWITCH, SKIPPED_CLASS_DOWNGRADE, SKIPPED_CLASS_UPGRADE), message, ruleSysId}',
        },
      },
    },
  },
  relations: {
    type: 'array',
    description: 'One result per relationship in the payload relations array',
    items: { type: 'object', properties: processedEntryProperties },
  },
  additionalCommittedItems: {
    type: 'array',
    description: 'CIs processed that were not in the payload items array',
    items: { type: 'object', properties: identifiedItemProperties },
  },
  additionalCommittedRelations: {
    type: 'array',
    description: 'Relationships processed that were not in the payload relations array',
    items: { type: 'object', properties: processedEntryProperties },
  },
  errorCount: {
    type: 'number',
    description:
      'Errors across every item and relation. ServiceNow answers 200 even when a CI is rejected, so check this before treating the call as applied.',
  },
  logContextId: {
    type: 'string',
    description: 'Context ID reported for this payload',
    nullable: true,
  },
}

export const identifyReconcileTool: IdentifyReconcileToolConfig = {
  id: 'servicenow_identify_reconcile',
  name: 'ServiceNow Identify and Reconcile CIs',
  description:
    'Insert or update configuration items in the CMDB through the Identification and Reconciliation engine (IRE), which matches each CI against identification rules to avoid duplicates and applies reconciliation rules to decide which source may update which attributes. Commits the changes; use Simulate ServiceNow Identify and Reconcile to preview them.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: identifyReconcileParams,

  request: {
    url: (params) => buildIdentifyReconcileUrl(params, '/api/now/identifyreconcile'),
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: buildIdentifyReconcileBody,
  },

  transformResponse: transformIdentifyReconcileResponse,

  outputs: identifyReconcileOutputs,
}
