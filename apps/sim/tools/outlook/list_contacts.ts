import { toArray, toRecord } from '@sim/utils/object'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  CleanedOutlookContact,
  OutlookListContactsParams,
  OutlookResultsResponse,
} from '@/tools/outlook/types'
import { OUTLOOK_CONTACT_OUTPUT_PROPERTIES } from '@/tools/outlook/types'
import { cleanOutlookContact, outlookGraphHeaders } from '@/tools/outlook/utils'
import { assertGraphNextPageUrlForCollection, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

const CONTACT_FIELDS =
  'id,displayName,givenName,surname,emailAddresses,businessPhones,mobilePhone,companyName,jobTitle'
const MAX_CONTACTS_PAGE_SIZE = 100

export const outlookListContactsTool: ToolConfig<
  OutlookListContactsParams,
  OutlookResultsResponse<CleanedOutlookContact[]>
> = {
  id: 'outlook_list_contacts',
  name: 'Outlook List Contacts',
  description: "List contacts in the user's default Outlook contacts folder",
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.MICROSOFT_GRAPH_ERRORS,

  oauth: {
    required: true,
    provider: 'outlook',
    requiredScopes: ['Contacts.ReadWrite'],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Outlook',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Maximum number of contacts per page (default: 10, max: ${MAX_CONTACTS_PAGE_SIZE})`,
    },
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextLink from a previous call to fetch the next page of contacts',
    },
  },

  request: {
    url: (params) => {
      if (params.pageToken) {
        const url = assertGraphNextPageUrlForCollection(params.pageToken, ['contacts'])
        if (decodeURIComponent(new URL(url).pathname).toLowerCase().includes('/contactfolders')) {
          throw new Error(
            'This page token belongs to a contact folder, not the default contacts. Clear the page token.'
          )
        }
        return url
      }
      const maxResults = params.maxResults
        ? Math.max(
            1,
            Math.min(Math.floor(Math.abs(Number(params.maxResults))), MAX_CONTACTS_PAGE_SIZE)
          )
        : 10
      const query = new URLSearchParams({ $top: String(maxResults), $select: CONTACT_FIELDS })
      return microsoftGraphUrl(`/v1.0/me/contacts?${query.toString()}`)
    },
    method: 'GET',
    headers: (params) => outlookGraphHeaders(params.accessToken),
  },

  transformResponse: async (response: Response) => {
    const data = toRecord(await response.json())
    const contacts = toArray(data.value).map(cleanOutlookContact)
    const nextLink = getGraphNextPageUrl(data) ?? null
    return {
      success: true,
      output: { message: `Found ${contacts.length} contact(s).`, results: contacts, nextLink },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'array',
      description: 'Contacts',
      items: { type: 'object', properties: OUTLOOK_CONTACT_OUTPUT_PROPERTIES },
    },
    nextLink: {
      type: 'string',
      description: 'Pass as pageToken to fetch the next page; null on the last page',
      optional: true,
      nullable: true,
    },
  },
}
