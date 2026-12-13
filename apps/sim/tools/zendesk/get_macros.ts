import { toArray } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import {
  buildZendeskUrl,
  cursorPageQuery,
  extractCursorPagingInfo,
  MACRO_OUTPUT_PROPERTIES,
  METADATA_OUTPUT,
  PAGING_OUTPUT,
  pickDeclared,
  readZendeskJson,
  ZENDESK_ACCOUNT_PARAMS,
  ZENDESK_CURSOR_PARAMS,
  type ZendeskAccountParams,
  type ZendeskListResponse,
  type ZendeskPaginationParams,
  zendeskJsonHeaders,
  zendeskListOutput,
} from '@/tools/zendesk/types'

interface ZendeskGetMacrosParams extends ZendeskAccountParams, ZendeskPaginationParams {
  macroActive?: string
  macroAccess?: string
}

/** @see https://developer.zendesk.com/api-reference/ticketing/business-rules/macros/#list-macros */
export const zendeskGetMacrosTool: ToolConfig<
  ZendeskGetMacrosParams,
  ZendeskListResponse<'macros'>
> = {
  id: 'zendesk_get_macros',
  name: 'Get Macros from Zendesk',
  description:
    'List the macros available to the signed-in user. Admins also get the personal macros of agents and other admins',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    macroActive: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: '"true" for only active macros, "false" for only inactive macros. Omit for both',
    },
    macroAccess: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only macros with this access: "personal", "agents", "shared", or "account". "agents" is for admins only',
    },
    ...ZENDESK_CURSOR_PARAMS,
  },

  request: {
    url: (params) => {
      const query = cursorPageQuery(params)
      if (params.macroActive) query.append('active', String(params.macroActive))
      if (params.macroAccess) query.append('access', params.macroAccess)
      return `${buildZendeskUrl(params.subdomain, '/macros')}?${query}`
    },
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response)
    const records = toArray(data.macros).map((record) =>
      pickDeclared(record, MACRO_OUTPUT_PROPERTIES)
    )
    return zendeskListOutput('macros', records, extractCursorPagingInfo(data))
  },

  outputs: {
    macros: {
      type: 'array',
      description: 'Macros',
      items: { type: 'object', properties: MACRO_OUTPUT_PROPERTIES },
    },
    paging: PAGING_OUTPUT,
    metadata: METADATA_OUTPUT,
  },
}
