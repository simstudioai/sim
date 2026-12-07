import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { OhSpottedListPagesParams, OhSpottedListPagesResponse } from '@/tools/ohspotted/types'
import { OHSPOTTED_PAGE_OUTPUT_PROPERTIES } from '@/tools/ohspotted/types'
import { assertCompanyOrJobUrl, mapOhSpottedPage } from '@/tools/ohspotted/utils'
import type { ToolConfig } from '@/tools/types'

export const ohspottedListPagesTool: ToolConfig<
  OhSpottedListPagesParams,
  OhSpottedListPagesResponse
> = {
  id: 'ohspotted_list_pages',
  name: 'OhSpotted List Followed Pages',
  description:
    'List the LinkedIn company pages and job posts you follow, newest first, with their state and latest signal. Send a LinkedIn address to know whether that page is on the list.',
  version: '1.0.0',
  effect: 'read',

  params: {
    url: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only the page that follows this LinkedIn address',
    },
    kind: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this kind of page: company or job',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number (defaults to 1)',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pages per page of results (defaults to 50, at most 100)',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'OhSpotted API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL('https://www.ohspotted.com/api/v1/targets')
      if (params.url?.trim()) url.searchParams.set('url', assertCompanyOrJobUrl(params.url))
      if (params.kind?.trim()) url.searchParams.set('kind', params.kind.trim())
      if (params.page != null) url.searchParams.set('page', String(params.page))
      if (params.limit != null) url.searchParams.set('limit', String(params.limit))
      return url.toString()
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        pages: toArray(data.targets).map(mapOhSpottedPage),
        total: toNumberOrNull(data.total),
        page: toNumberOrNull(data.page),
      },
    }
  },

  outputs: {
    pages: {
      type: 'array',
      description: 'Followed pages on this page of results',
      optional: true,
      items: { type: 'object', properties: OHSPOTTED_PAGE_OUTPUT_PROPERTIES },
    },
    total: {
      type: 'number',
      description: 'Pages on the list (of that kind)',
      optional: true,
    },
    page: {
      type: 'number',
      description: 'Page of results returned',
      optional: true,
    },
  },
}
