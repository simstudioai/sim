import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_TEMPLATE_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoTemplateResponse, KlaviyoUpdateTemplateParams } from '@/tools/klaviyo/types'
import {
  buildKlaviyoTemplateAttributes,
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoTrimmed,
  klaviyoUrl,
  mapKlaviyoTemplate,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/update_template */
export const klaviyoUpdateTemplateTool: ToolConfig<
  KlaviyoUpdateTemplateParams,
  KlaviyoTemplateResponse
> = {
  id: 'klaviyo_update_template',
  name: 'Klaviyo Update Template',
  description:
    'Update a Klaviyo email template: its name, HTML, plain text, AMP version, or drag-and-drop definition.',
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
      description: 'ID of the template to update',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New name of the template',
    },
    html: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New HTML (not allowed for SYSTEM_DRAGGABLE templates)',
    },
    text: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New plain-text version',
    },
    amp: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New AMP version (not allowed for SYSTEM_DRAGGABLE templates)',
    },
    definition: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'New drag-and-drop definition for a SYSTEM_DRAGGABLE template, as a JSON object',
    },
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/templates/${safeUrlPathSegment(params.templateId, 'templateId')}`),
    method: 'PATCH',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => {
      const name = klaviyoTrimmed(params.name)
      return {
        data: {
          type: 'template',
          id: klaviyoTrimmed(params.templateId),
          attributes: {
            ...(name ? { name } : {}),
            ...buildKlaviyoTemplateAttributes(params),
          },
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
      description: 'The updated template',
      properties: KLAVIYO_TEMPLATE_PROPERTIES,
    },
  },
}
