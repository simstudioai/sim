import { toRecord } from '@sim/utils/object'
import type {
  OhSpottedFollowPageParams,
  OhSpottedFollowPageResponse,
} from '@/tools/ohspotted/types'
import { OHSPOTTED_PAGE_OUTPUT_PROPERTIES } from '@/tools/ohspotted/types'
import { assertCompanyOrJobUrl, mapOhSpottedPage } from '@/tools/ohspotted/utils'
import type { ToolConfig } from '@/tools/types'

export const ohspottedFollowPageTool: ToolConfig<
  OhSpottedFollowPageParams,
  OhSpottedFollowPageResponse
> = {
  id: 'ohspotted_follow_page',
  name: 'OhSpotted Follow Page',
  description:
    'Follow a public LinkedIn company page or job post: OhSpotted reads it once a day and records what changed as company and hiring signals. Each daily read costs 3 credits for a company page and 1 for a job post.',
  version: '1.0.0',
  effect: 'write',

  params: {
    url: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'LinkedIn address of a company page (linkedin.com/company/...) or job post (linkedin.com/jobs/view/...)',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'OhSpotted API key',
    },
  },

  request: {
    url: 'https://www.ohspotted.com/api/v1/targets',
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      url: assertCompanyOrJobUrl(params.url),
    }),
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        ...mapOhSpottedPage(data),
      },
    }
  },

  outputs: {
    ...OHSPOTTED_PAGE_OUTPUT_PROPERTIES,
  },
}
