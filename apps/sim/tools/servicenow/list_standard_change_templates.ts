import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowListStandardChangeTemplatesParams,
  ServiceNowListStandardChangeTemplatesResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  toRecordArray,
  withQueryString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listStandardChangeTemplatesTool: ToolConfig<
  ServiceNowListStandardChangeTemplatesParams,
  ServiceNowListStandardChangeTemplatesResponse
> = {
  id: 'servicenow_list_standard_change_templates',
  name: 'List ServiceNow Standard Change Templates',
  description:
    'List the standard change templates on a ServiceNow instance, via the Change Management API. Pass a template sys_id to Create ServiceNow Standard Change.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'ServiceNow encoded query used to filter the templates (e.g., "active=true^ORDERBYnumber").',
    },
    textSearch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Text to search for across all template fields (full text search).',
    },
    order: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Field to sort the templates by. ServiceNow defaults to number.',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Maximum number of templates to return (sysparm_limit). ServiceNow defaults to 500.',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of templates to skip for pagination (sysparm_offset).',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const searchParams = new URLSearchParams()

      if (params.query) searchParams.append('sysparm_query', params.query)
      if (params.textSearch) searchParams.append('textSearch', params.textSearch)
      if (params.order) searchParams.append('order', params.order)
      if (params.limit !== undefined && params.limit !== null) {
        searchParams.append('sysparm_limit', String(params.limit))
      }
      if (params.offset !== undefined && params.offset !== null) {
        searchParams.append('sysparm_offset', String(params.offset))
      }

      return withQueryString(`${baseUrl}/api/sn_chg_rest/change/standard/template`, searchParams)
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const templates = toRecordArray(data.result)

    return {
      success: true,
      output: {
        templates,
        metadata: { recordCount: templates.length },
      },
    }
  },

  outputs: {
    templates: {
      type: 'array',
      description:
        'Standard change templates. Columns depend on the instance; every field is an object of the form {value, display_value}. sys_id.value is the template sys_id that Create ServiceNow Standard Change takes, and template holds the underlying template record',
    },
    metadata: {
      type: 'json',
      description: 'Operation metadata',
      properties: {
        recordCount: { type: 'number', description: 'Number of templates returned' },
      },
    },
  },
}
