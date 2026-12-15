import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  CleanedOutlookCategory,
  OutlookCreateCategoryParams,
  OutlookResultsResponse,
} from '@/tools/outlook/types'
import { OUTLOOK_CATEGORY_OUTPUT_PROPERTIES } from '@/tools/outlook/types'
import { cleanOutlookCategory, outlookGraphHeaders } from '@/tools/outlook/utils'
import type { ToolConfig } from '@/tools/types'

/** Graph's `categoryColor` values: `none` or `preset0` through `preset24`. */
const CATEGORY_COLOR_PATTERN = /^(none|preset(\d|1\d|2[0-4]))$/i

export const outlookCreateCategoryTool: ToolConfig<
  OutlookCreateCategoryParams,
  OutlookResultsResponse<CleanedOutlookCategory>
> = {
  id: 'outlook_create_category',
  name: 'Outlook Create Category',
  description: "Add a category to the user's Outlook master category list",
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.MICROSOFT_GRAPH_ERRORS,

  oauth: {
    required: true,
    provider: 'outlook',
    requiredScopes: ['MailboxSettings.ReadWrite'],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Outlook',
    },
    displayName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name of the category (must be unique; cannot be renamed later)',
    },
    color: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Color preset: none or preset0 through preset24 (e.g. preset0 is red)',
    },
  },

  request: {
    url: () => microsoftGraphUrl('/v1.0/me/outlook/masterCategories'),
    method: 'POST',
    headers: (params) => outlookGraphHeaders(params.accessToken, true),
    body: (params) => {
      const displayName = params.displayName?.trim()
      if (!displayName) throw new Error('displayName is required')
      const color = params.color?.trim()
      if (color && !CATEGORY_COLOR_PATTERN.test(color)) {
        throw new Error('color must be none or preset0 through preset24')
      }
      return { displayName, ...(color ? { color: color.toLowerCase() } : {}) }
    },
  },

  transformResponse: async (response: Response) => {
    const category = cleanOutlookCategory(await response.json())
    return {
      success: true,
      output: {
        message: `Created category "${category.displayName ?? category.id}".`,
        results: category,
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'object',
      description: 'The created category',
      properties: OUTLOOK_CATEGORY_OUTPUT_PROPERTIES,
    },
  },
}
