import { toArray } from '@sim/utils/object'
import type {
  NetlifyListFormSubmissionsParams,
  NetlifySubmissionsResponse,
} from '@/tools/netlify/types'
import {
  mapSubmission,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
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

export const netlifyListFormSubmissionsTool: ToolConfig<
  NetlifyListFormSubmissionsParams,
  NetlifySubmissionsResponse
> = {
  id: 'netlify_list_form_submissions',
  name: 'Netlify List Form Submissions',
  description:
    'List the verified submissions of one form, or its spam submissions, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    formId: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Form ID' },
    ...NETLIFY_SUBMISSION_LIST_PARAMS,
  },
  request: {
    url: (params) =>
      netlifyUrl(
        `/forms/${safeUrlPathSegment(params.formId, 'formId')}/submissions`,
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
