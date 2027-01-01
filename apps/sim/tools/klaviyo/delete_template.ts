import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoDeletedResponse, KlaviyoTemplateIdParams } from '@/tools/klaviyo/types'
import { KLAVIYO_OAUTH, klaviyoHeaders, klaviyoUrl } from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/delete_template */
export const klaviyoDeleteTemplateTool: ToolConfig<
  KlaviyoTemplateIdParams,
  KlaviyoDeletedResponse
> = {
  id: 'klaviyo_delete_template',
  name: 'Klaviyo Delete Template',
  description: 'Delete a Klaviyo email template by ID.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    templateId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the template to delete',
    },
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/templates/${safeUrlPathSegment(params.templateId, 'templateId')}`),
    method: 'DELETE',
    headers: (params) => klaviyoHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the template was deleted' },
  },
}
