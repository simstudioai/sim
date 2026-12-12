import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowSubmitRecordProducerParams,
  ServiceNowSubmitRecordProducerResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseJsonObjectParam,
  parseServiceNowResponse,
  readString,
  toRecordObject,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const submitRecordProducerTool: ToolConfig<
  ServiceNowSubmitRecordProducerParams,
  ServiceNowSubmitRecordProducerResponse
> = {
  id: 'servicenow_submit_record_producer',
  name: 'Submit ServiceNow Record Producer',
  description:
    'Submit a ServiceNow record producer (a catalog item of type record_producer) with its variables, creating the record it produces, such as an incident. Returns the new record number, sys_id, and table.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    recordProducerSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'sys_id of the record producer catalog item. Use List ServiceNow Catalog Items to find it.',
    },
    variables: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Name-value pairs for the record producer variables, as a JSON object (e.g., {"urgency": "2", "comments": "Laptop will not boot"}). Use Get ServiceNow Catalog Item to read the variable names.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const producerSysId = params.recordProducerSysId?.trim()
      if (!producerSysId) {
        throw new Error('A record producer sys_id is required')
      }
      return `${baseUrl}/api/sn_sc/servicecatalog/items/${safeUrlPathSegment(producerSysId, 'recordProducerSysId')}/submit_producer`
    },
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const variables = parseJsonObjectParam(params.variables, 'variables')
      return { variables }
    },
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const result = toRecordObject(data.result)

    return {
      success: true,
      output: {
        sysId: readString(result, 'sys_id'),
        number: readString(result, 'number'),
        table: readString(result, 'table'),
        record: readString(result, 'record'),
        redirectUrl: readString(result, 'redirect_url'),
        redirectPortalUrl: readString(result, 'redirect_portal_url'),
        redirectTo: readString(result, 'redirect_to'),
        parentId: readString(result, 'parent_id'),
        parentTable: readString(result, 'parent_table'),
      },
    }
  },

  outputs: {
    sysId: { type: 'string', description: 'Sys_id of the created record', nullable: true },
    number: {
      type: 'string',
      description: 'Number of the created record, e.g. INC0010006',
      nullable: true,
    },
    table: {
      type: 'string',
      description: 'Table the record was created in, e.g. incident',
      nullable: true,
    },
    record: {
      type: 'string',
      description: 'Table API relative path of the created record',
      nullable: true,
    },
    redirectUrl: {
      type: 'string',
      description: 'Relative URL that opens the created record',
      nullable: true,
    },
    redirectPortalUrl: {
      type: 'string',
      description: 'Service Portal redirect URL',
      nullable: true,
    },
    redirectTo: { type: 'string', description: 'Redirect value', nullable: true },
    parentId: {
      type: 'string',
      description: 'Sys_id of the parent record the request was created from, if any',
      nullable: true,
    },
    parentTable: { type: 'string', description: 'Name of the parent table', nullable: true },
  },
}
