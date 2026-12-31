import { toArray, toRecord } from '@sim/utils/object'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  CleanedOutlookCategory,
  OutlookAccessTokenParams,
  OutlookResultsResponse,
} from '@/tools/outlook/types'
import { OUTLOOK_CATEGORY_OUTPUT_PROPERTIES } from '@/tools/outlook/types'
import { cleanOutlookCategory, outlookGraphHeaders } from '@/tools/outlook/utils'
import type { ToolConfig } from '@/tools/types'

export const outlookListCategoriesTool: ToolConfig<
  OutlookAccessTokenParams,
  OutlookResultsResponse<CleanedOutlookCategory[]>
> = {
  id: 'outlook_list_categories',
  name: 'Outlook List Categories',
  description: "List the categories defined in the user's Outlook master category list",
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.MICROSOFT_GRAPH_ERRORS,

  oauth: {
    required: true,
    provider: 'outlook',
    requiredScopes: ['MailboxSettings.Read'],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Outlook',
    },
  },

  request: {
    url: () => microsoftGraphUrl('/v1.0/me/outlook/masterCategories'),
    method: 'GET',
    headers: (params) => outlookGraphHeaders(params.accessToken),
  },

  transformResponse: async (response: Response) => {
    const data = toRecord(await response.json())
    const categories = toArray(data.value).map(cleanOutlookCategory)
    return {
      success: true,
      output: { message: `Found ${categories.length} categories.`, results: categories },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'array',
      description: 'Categories',
      items: { type: 'object', properties: OUTLOOK_CATEGORY_OUTPUT_PROPERTIES },
    },
  },
}
