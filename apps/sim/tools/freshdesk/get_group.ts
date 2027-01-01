import { FRESHDESK_GROUP_PROPERTIES } from '@/tools/freshdesk/outputs'
import type { FreshdeskGroupIdParams, FreshdeskGroupResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskGetGroupTool: ToolConfig<FreshdeskGroupIdParams, FreshdeskGroupResponse> = {
  id: 'freshdesk_get_group',
  name: 'Freshdesk Get Group',
  description: 'Read an agent group, including the IDs of its agents. Needs an admin API key.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    groupId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Group ID',
    },
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, `/groups/${freshdeskId(params.groupId, 'groupId')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { group: mapFreshworksFields(await response.json(), FRESHDESK_GROUP_PROPERTIES) },
  }),
  outputs: {
    group: { type: 'object', description: 'The group', properties: FRESHDESK_GROUP_PROPERTIES },
  },
}
