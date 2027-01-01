import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSALES_ACTIVITY_PROPERTIES } from '@/tools/freshsales/outputs'
import { recordIdParam } from '@/tools/freshsales/params'
import type {
  FreshsalesContactActivitiesResponse,
  FreshsalesListContactActivitiesParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_READ,
  freshsalesId,
  freshsalesNumber,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesListContactActivitiesTool: ToolConfig<
  FreshsalesListContactActivitiesParams,
  FreshsalesContactActivitiesResponse
> = {
  id: 'freshsales_list_contact_activities',
  name: 'Freshsales List Contact Activities',
  description:
    'List the timeline of a contact: stage changes, appointments, emails and other activity.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    contactId: recordIdParam('Contact ID'),
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Most activities to return',
    },
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) => {
      const limit = freshsalesNumber(params.limit, 'limit')
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
        throw new Error('limit must be a whole number, 1 or more')
      }
      return freshsalesUrl(
        params.domain,
        `/contacts/${freshsalesId(params.contactId, 'contactId')}/activities`,
        { limit }
      )
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        activities: toArray(data.activities).map((entry) =>
          mapFreshworksFields(entry, FRESHSALES_ACTIVITY_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    activities: {
      type: 'array',
      description: 'Activities on the contact',
      items: { type: 'object', properties: FRESHSALES_ACTIVITY_PROPERTIES },
    },
  },
}
