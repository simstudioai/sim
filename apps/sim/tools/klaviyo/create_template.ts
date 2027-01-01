import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_TEMPLATE_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoCreateTemplateParams, KlaviyoTemplateResponse } from '@/tools/klaviyo/types'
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

/** @see https://developers.klaviyo.com/en/reference/create_template */
export const klaviyoCreateTemplateTool: ToolConfig<
  KlaviyoCreateTemplateParams,
  KlaviyoTemplateResponse
> = {
  id: 'klaviyo_create_template',
  name: 'Klaviyo Create Template',
  description:
    'Create a Klaviyo email template from HTML (CODE or USER_DRAGGABLE) or a drag-and-drop definition (SYSTEM_DRAGGABLE). An account can create at most 1,000 templates through the API.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name of the template',
    },
    editorType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Editor type: CODE, USER_DRAGGABLE, or SYSTEM_DRAGGABLE',
    },
    html: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'HTML of the template. Required for CODE and USER_DRAGGABLE; not allowed for SYSTEM_DRAGGABLE.',
    },
    text: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Plain-text version of the template',
    },
    amp: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'AMP version of the template (needs AMP Email enabled; not for SYSTEM_DRAGGABLE)',
    },
    definition: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Drag-and-drop definition for a SYSTEM_DRAGGABLE template, as a JSON object',
    },
  },
  request: {
    url: () => klaviyoUrl('/templates'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => {
      const editorType = klaviyoTrimmed(params.editorType)
      const attributes = buildKlaviyoTemplateAttributes(params)
      if (editorType === 'SYSTEM_DRAGGABLE' && (attributes.html || attributes.amp)) {
        throw new Error('SYSTEM_DRAGGABLE templates take a definition, not HTML or AMP')
      }
      if (editorType === 'SYSTEM_DRAGGABLE' && !attributes.definition) {
        throw new Error('definition is required for SYSTEM_DRAGGABLE templates')
      }
      if (editorType !== 'SYSTEM_DRAGGABLE' && !attributes.html) {
        throw new Error('html is required for CODE and USER_DRAGGABLE templates')
      }
      return {
        data: {
          type: 'template',
          attributes: { name: klaviyoTrimmed(params.name), editor_type: editorType, ...attributes },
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
      description: 'The created template',
      properties: KLAVIYO_TEMPLATE_PROPERTIES,
    },
  },
}
