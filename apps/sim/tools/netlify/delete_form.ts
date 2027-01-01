import type { NetlifyDeletedResponse, NetlifyFormIdParams } from '@/tools/netlify/types'
import {
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_SITE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyDeleteFormTool: ToolConfig<NetlifyFormIdParams, NetlifyDeletedResponse> = {
  id: 'netlify_delete_form',
  name: 'Netlify Delete Form',
  description: 'Delete a form and all of its submissions.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    ...NETLIFY_SITE_ID_PARAM,
    formId: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Form ID' },
  },
  request: {
    url: (params) =>
      netlifyUrl(
        `/sites/${safeUrlPathSegment(params.siteId, 'siteId')}/forms/${safeUrlPathSegment(params.formId, 'formId')}`
      ),
    method: 'DELETE',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the form was deleted' },
  },
}
