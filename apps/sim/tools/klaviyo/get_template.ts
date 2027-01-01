import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_TEMPLATE_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoGetTemplateParams, KlaviyoTemplateResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoTemplate,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_template */
export const klaviyoGetTemplateTool: ToolConfig<KlaviyoGetTemplateParams, KlaviyoTemplateResponse> =
  {
    id: 'klaviyo_get_template',
    name: 'Klaviyo Get Template',
    description:
      'Get a Klaviyo email template by ID with its HTML, plain text, and AMP versions, optionally with its drag-and-drop definition.',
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
        description: 'Klaviyo template ID',
      },
      includeDefinition: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Include the drag-and-drop definition of a SYSTEM_DRAGGABLE template',
      },
    },
    request: {
      url: (params) =>
        klaviyoUrl(`/templates/${safeUrlPathSegment(params.templateId, 'templateId')}`, {
          'additional-fields[template]': params.includeDefinition ? 'definition' : undefined,
        }),
      ...KLAVIYO_READ,
    },
    transformResponse: async (response) => ({
      success: true,
      output: { template: mapKlaviyoTemplate(await readKlaviyoData(response)) },
    }),
    outputs: {
      template: {
        type: 'json',
        description: 'The template',
        properties: KLAVIYO_TEMPLATE_PROPERTIES,
      },
    },
  }
