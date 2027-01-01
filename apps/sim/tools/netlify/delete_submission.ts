import type { NetlifyDeletedResponse, NetlifySubmissionIdParams } from '@/tools/netlify/types'
import {
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyDeleteSubmissionTool: ToolConfig<
  NetlifySubmissionIdParams,
  NetlifyDeletedResponse
> = {
  id: 'netlify_delete_submission',
  name: 'Netlify Delete Submission',
  description: 'Delete one form submission, such as spam or a request to erase personal data.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    submissionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Submission ID',
    },
  },
  request: {
    url: (params) =>
      netlifyUrl(`/submissions/${safeUrlPathSegment(params.submissionId, 'submissionId')}`),
    method: 'DELETE',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the submission was deleted' },
  },
}
