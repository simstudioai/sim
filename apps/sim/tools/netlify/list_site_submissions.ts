import { toArray } from '@sim/utils/object'
import type {
  NetlifyListSiteSubmissionsParams,
  NetlifySubmissionsResponse,
} from '@/tools/netlify/types'
import {
  mapSubmission,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_SITE_ID_PARAM,
  NETLIFY_SUBMISSION_LIST_PARAMS,
  netlifyHeaders,
  netlifyNextPage,
  netlifySubmissionListQuery,
  netlifyUrl,
  NEXT_PAGE_OUTPUT,
  SUBMISSION_PROPERTIES,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyListSiteSubmissionsTool: ToolConfig<
  NetlifyListSiteSubmissionsParams,
  NetlifySubmissionsResponse
> = {
  id: 'netlify_list_site_submissions',
  name: 'Netlify List Site Submissions',
  description:
    'List the verified submissions of every form on a site, or their spam submissions, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_SITE_ID_PARAM, ...NETLIFY_SUBMISSION_LIST_PARAMS },
  request: {
    url: (params) =>
      netlifyUrl(
        `/sites/${safeUrlPathSegment(params.siteId, 'siteId')}/submissions`,
        netlifySubmissionListQuery(params)
      ),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = toArray(await response.json())
    return {
      success: true,
      output: { submissions: data.map(mapSubmission), nextPage: netlifyNextPage(response) },
    }
  },
  outputs: {
    submissions: {
      type: 'array',
      description: 'Form submissions',
      items: { type: 'object', properties: SUBMISSION_PROPERTIES },
    },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
