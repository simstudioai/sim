import { ErrorExtractorId } from '@/tools/error-extractors'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowListChangeModelsParams,
  ServiceNowListChangeModelsResponse,
} from '@/tools/servicenow/types'
import {
  appendReadParams,
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  toRecordArray,
  withQueryString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listChangeModelsTool: ToolConfig<
  ServiceNowListChangeModelsParams,
  ServiceNowListChangeModelsResponse
> = {
  id: 'servicenow_list_change_models',
  name: 'List ServiceNow Change Models',
  description:
    'List the change models (chg_model) on a ServiceNow instance, via the Change Management API, to find the model that best fits a change request before creating it.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'ServiceNow encoded query used to filter the change models (e.g., "active=true^ORDERBYname").',
    },
    textSearch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Text to search for across all change model fields (full text search).',
    },
    order: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Field to sort the change models by. ServiceNow defaults to name.',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of change models to skip for pagination (sysparm_offset).',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const searchParams = new URLSearchParams()

      if (params.textSearch) searchParams.append('textSearch', params.textSearch)
      if (params.order) searchParams.append('order', params.order)
      appendReadParams(searchParams, { query: params.query, offset: params.offset })

      return withQueryString(`${baseUrl}/api/sn_chg_rest/change/model`, searchParams)
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const models = toRecordArray(data.result)

    return {
      success: true,
      output: {
        models,
        metadata: { recordCount: models.length },
      },
    }
  },

  outputs: {
    models: {
      type: 'array',
      description:
        'Change models. Each field of the chg_model record is an object of the form {value, display_value}, some also with display_value_internal: for example sys_id, name, description, active, default_change_model, available_in_ui, record_preset, state_field, and table_name',
    },
    metadata: {
      type: 'json',
      description: 'Operation metadata',
      properties: {
        recordCount: { type: 'number', description: 'Number of change models returned' },
      },
    },
  },
}
