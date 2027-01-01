import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_TEMPLATE_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoCloneTemplateParams, KlaviyoTemplateResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoTrimmed,
  klaviyoUrl,
  mapKlaviyoTemplate,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/clone_template */
export const klaviyoCloneTemplateTool: ToolConfig<
  KlaviyoCloneTemplateParams,
  KlaviyoTemplateResponse
> = {
  id: 'klaviyo_clone_template',
  name: 'Klaviyo Clone Template',
  description:
    'Copy a Klaviyo email template under a new name. An account can create at most 1,000 templates through the API.',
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
      description: 'ID of the template to copy',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name of the copy',
    },
  },
  request: {
    url: () => klaviyoUrl('/template-clone'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => {
      const name = klaviyoTrimmed(params.name)
      return {
        data: {
          type: 'template',
          id: klaviyoTrimmed(params.templateId),
          attributes: name ? { name } : {},
        },
      }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { template: mapKlaviyoTemplate(await readKlaviyoData(response)) },
  }),
  outputs: {
    template: {
      type: 'json',
      description: 'The new copy',
      properties: KLAVIYO_TEMPLATE_PROPERTIES,
    },
  },
}
