import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_TEMPLATE_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoRenderTemplateParams, KlaviyoTemplateResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoTrimmed,
  klaviyoUrl,
  mapKlaviyoTemplate,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import { parseJsonObjectParam } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/render_template */
export const klaviyoRenderTemplateTool: ToolConfig<
  KlaviyoRenderTemplateParams,
  KlaviyoTemplateResponse
> = {
  id: 'klaviyo_render_template',
  name: 'Klaviyo Render Template',
  description:
    'Render a Klaviyo email template with sample data and get back its HTML, plain text, and AMP versions. Saves nothing.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    templateId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the template to render',
    },
    context: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Values for the template variables as a JSON object, e.g. {"first_name": "Jane"}. Variables without a value render as nothing.',
    },
  },
  request: {
    url: () => klaviyoUrl('/template-render'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => ({
      data: {
        type: 'template',
        id: klaviyoTrimmed(params.templateId),
        attributes: { context: parseJsonObjectParam(params.context, 'context') ?? {} },
      },
    }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { template: mapKlaviyoTemplate(await readKlaviyoData(response)) },
  }),
  outputs: {
    template: {
      type: 'json',
      description: 'The rendered template; html, text, and amp hold the rendered content',
      properties: KLAVIYO_TEMPLATE_PROPERTIES,
    },
  },
}
