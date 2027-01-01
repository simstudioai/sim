import { toBooleanFromInput, toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { BREVO_PAGE_COUNT_OUTPUT, BREVO_TEMPLATE_PROPERTIES } from '@/tools/brevo/outputs'
import type { BrevoListTemplatesParams, BrevoTemplatesPageResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoPageParams,
  brevoPageQuery,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-smtp-templates */
export const brevoListTemplatesTool: ToolConfig<
  BrevoListTemplatesParams,
  BrevoTemplatesPageResponse
> = {
  id: 'brevo_list_templates',
  name: 'Brevo List Templates',
  description:
    'List transactional email templates with their subject, sender, status and HTML, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    templateStatus: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only active (true) or inactive (false) templates',
    },
    ...brevoPageParams(50, 1000),
  },
  request: {
    ...BREVO_READ,
    url: (params) =>
      brevoUrl('/smtp/templates', {
        templateStatus: toBooleanFromInput(params.templateStatus),
        ...brevoPageQuery(params, 1000),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        templates: toArray(data.templates).map((template) =>
          pickBrevo(template, BREVO_TEMPLATE_PROPERTIES)
        ),
        count: toNumberOrNull(data.count),
      },
    }
  },
  outputs: {
    templates: {
      type: 'array',
      description: 'Templates on this page',
      items: { type: 'object', properties: BREVO_TEMPLATE_PROPERTIES },
    },
    count: BREVO_PAGE_COUNT_OUTPUT,
  },
}
