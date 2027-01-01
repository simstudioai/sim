import { toRecord } from '@sim/utils/object'
import { FRESHDESK_MATCH_PROPERTIES } from '@/tools/freshdesk/outputs'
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

export const freshdeskSearchCompaniesTool: ToolConfig<
  FreshdeskAutocompleteParams,
  FreshdeskMatchesResponse
> = {
  id: 'freshdesk_search_companies',
  name: 'Freshdesk Search Companies',
  description:
    'Find companies by the start of a word in their name, ignoring case. "acme" finds Acme Inc., "cme" does not.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_TERM_PARAM,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, '/companies/autocomplete', { name: params.term?.trim() }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { matches: mapFreshdeskList(data.companies, FRESHDESK_MATCH_PROPERTIES) },
    }
  },
  outputs: {
    matches: {
      type: 'array',
      description: 'Matching companies',
      items: { type: 'object', properties: FRESHDESK_MATCH_PROPERTIES },
    },
  },
}
