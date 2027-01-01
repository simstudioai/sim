import { FRESHDESK_AGENT_MATCH_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_TERM_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskAutocompleteParams, FreshdeskMatchesResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskSearchAgentsTool: ToolConfig<
  FreshdeskAutocompleteParams,
  FreshdeskMatchesResponse
> = {
  id: 'freshdesk_search_agents',
  name: 'Freshdesk Search Agents',
  description:
    'Find agents by the start of a word in their name or email, ignoring case. Needs an admin API key.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    term: {
      ...FRESHDESK_TERM_PARAM.term,
      description: 'Start of a word in the name or email, such as Jon',
    },
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, '/agents/autocomplete', { term: params.term?.trim() }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { matches: mapFreshdeskList(await response.json(), FRESHDESK_AGENT_MATCH_PROPERTIES) },
  }),
  outputs: {
    matches: {
      type: 'array',
      description: 'Matching agents',
      items: { type: 'object', properties: FRESHDESK_AGENT_MATCH_PROPERTIES },
    },
  },
}
