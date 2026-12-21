import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { CONTACT_SEARCH_OUTPUT } from '@/tools/zoominfo/outputs'
import {
  zoominfoAdditionalFiltersParam,
  zoominfoAuthParams,
  zoominfoFirmographicParams,
  zoominfoPageParams,
} from '@/tools/zoominfo/params'
import type {
  ZoomInfoSearchContactsParams,
  ZoomInfoSearchContactsResponse,
} from '@/tools/zoominfo/types'
import {
  extractDataArray,
  extractPagination,
  paginationOutputProperties,
  transformZoomInfoResponse,
} from '@/tools/zoominfo/utils'

export const zoominfoSearchContactsTool: InternalToolConfig<
  ZoomInfoSearchContactsParams,
  ZoomInfoSearchContactsResponse
> = {
  id: 'zoominfo_search_contacts',
  name: 'ZoomInfo Search Contacts',
  description:
    'Search ZoomInfo for contacts (people) by name, job title, company, and other filters. Does not return emails or phone numbers — use Enrich Contacts for engagement data.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    firstName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'First name',
    },
    lastName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Last name',
    },
    fullName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Full name',
    },
    personId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ZoomInfo contact ID (comma-separated for up to 500)',
    },
    emailAddress: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email address (comma-separated for multiple)',
    },
    jobTitle: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Job title; join several with OR',
    },
    managementLevel: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Management level — JSON array or comma-separated list. Sent to the API as a comma-separated string. Values: Board Member, C Level Exec, VP Level Exec, Director, Manager, Non Manager',
    },
    department: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Department — JSON array or comma-separated list. Sent to the API as a comma-separated string. Use Lookup Data for accepted values.',
    },
    jobFunction: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Job function. Use Lookup Data for accepted values.',
    },
    companyId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ZoomInfo company ID (comma-separated for multiple)',
    },
    companyName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Company name',
    },
    companyWebsite: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Company website in http://www.example.com format (comma-separated for multiple)',
    },
    ...zoominfoFirmographicParams,
    contactAccuracyScoreMin: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Minimum accuracy score (70-99)',
    },
    contactAccuracyScoreMax: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum accuracy score (70-99)',
    },
    lastUpdatedDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only contacts updated after this date (YYYY-MM-DD)',
    },
    requiredFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Fields that must exist in results — JSON array or comma-separated list, e.g. ["email","phone"]',
    },
    excludePartialProfiles: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Exclude partial profiles',
    },
    ...zoominfoAdditionalFiltersParam,
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Field to sort by: contactAccuracyScore, lastName, companyName, hierarchy, sourceCount, lastMentioned, or relevance',
    },
    sortOrder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort order (asc or desc)',
    },
    ...zoominfoPageParams,
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return {
      success: true,
      output: { contacts: extractDataArray(data), ...extractPagination(data) },
    }
  },

  outputs: {
    contacts: CONTACT_SEARCH_OUTPUT,
    ...paginationOutputProperties,
  },
}
