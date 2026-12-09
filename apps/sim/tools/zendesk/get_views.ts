import { toArray } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import {
  buildZendeskUrl,
  cursorPageQuery,
  extractCursorPagingInfo,
  METADATA_OUTPUT,
  PAGING_OUTPUT,
  pickDeclared,
  readZendeskJson,
  VIEW_OUTPUT_PROPERTIES,
  ZENDESK_ACCOUNT_PARAMS,
  ZENDESK_CURSOR_PARAMS,
  type ZendeskAccountParams,
  type ZendeskListResponse,
  type ZendeskPaginationParams,
  zendeskJsonHeaders,
  zendeskListOutput,
} from '@/tools/zendesk/types'

interface ZendeskGetViewsParams extends ZendeskAccountParams, ZendeskPaginationParams {
  viewActive?: string
  viewAccess?: string
}

/** @see https://developer.zendesk.com/api-reference/ticketing/business-rules/views/#list-views */
export const zendeskGetViewsTool: ToolConfig<
  ZendeskGetViewsParams,
  ZendeskListResponse<'views'>
> = {
  id: 'zendesk_get_views',
  name: 'Get Views from Zendesk',
  description: 'List the shared and personal views available to the signed-in user',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    viewActive: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: '"true" for only active views, "false" for only inactive views. Omit for both',
    },
    viewAccess: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only views with this access: "personal", "shared", or "account"',
    },
    ...ZENDESK_CURSOR_PARAMS,
  },

  request: {
    url: (params) => {
      const query = cursorPageQuery(params)
      if (params.viewActive) query.append('active', String(params.viewActive))
      if (params.viewAccess) query.append('access', params.viewAccess)
      return `${buildZendeskUrl(params.subdomain, '/views')}?${query}`
    },
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'get_views')
    const records = toArray(data.views).map((record) =>
      pickDeclared(record, VIEW_OUTPUT_PROPERTIES)
    )
    return zendeskListOutput('views', records, extractCursorPagingInfo(data))
  },

  outputs: {
    views: {
      type: 'array',
      description: 'Views',
      items: { type: 'object', properties: VIEW_OUTPUT_PROPERTIES },
    },
    paging: PAGING_OUTPUT,
    metadata: METADATA_OUTPUT,
  },
}
