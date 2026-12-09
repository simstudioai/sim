import { toArray } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import {
  buildZendeskUrl,
  cursorPageQuery,
  extractCursorPagingInfo,
  GROUP_OUTPUT_PROPERTIES,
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

type ZendeskGetGroupsParams = ZendeskAccountParams & ZendeskPaginationParams

/** @see https://developer.zendesk.com/api-reference/ticketing/groups/groups/#list-groups */
export const zendeskGetGroupsTool: ToolConfig<
  ZendeskGetGroupsParams,
  ZendeskListResponse<'groups'>
> = {
  id: 'zendesk_get_groups',
  name: 'Get Groups from Zendesk',
  description: 'List the agent groups tickets can be assigned to',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    ...ZENDESK_CURSOR_PARAMS,
  },

  request: {
    url: (params) => `${buildZendeskUrl(params.subdomain, '/groups')}?${cursorPageQuery(params)}`,
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'get_groups')
    const records = toArray(data.groups).map((record) =>
      pickDeclared(record, GROUP_OUTPUT_PROPERTIES)
    )
    return zendeskListOutput('groups', records, extractCursorPagingInfo(data))
  },

  outputs: {
    groups: {
      type: 'array',
      description: 'Groups',
      items: { type: 'object', properties: GROUP_OUTPUT_PROPERTIES },
    },
    paging: PAGING_OUTPUT,
    metadata: METADATA_OUTPUT,
  },
}
