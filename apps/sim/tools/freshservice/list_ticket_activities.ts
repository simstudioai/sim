import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_ACTIVITY_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceActivitiesResponse,
  FreshserviceListTicketActivitiesParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

/** Only the token is taken from the link Freshservice sends; the link itself is never followed. */
function nextToken(link: unknown): string | null {
  if (typeof link !== 'string' || !URL.canParse(link)) return null
  return new URL(link).searchParams.get('start_token')
}

export const freshserviceListTicketActivitiesTool: ToolConfig<
  FreshserviceListTicketActivitiesParams,
  FreshserviceActivitiesResponse
> = {
  id: 'freshservice_list_ticket_activities',
  name: 'Freshservice List Ticket Activities',
  description: 'Read the history of a ticket, 20 entries at a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ticketId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Ticket ID, such as 12 or INC-12',
    },
    startToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextToken from the previous call',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/activities`,
        { start_token: params.startToken?.trim() }
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        activities: toArray(data.activities).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_ACTIVITY_PROPERTIES)
        ),
        nextToken: nextToken(data.next_page_url),
      },
    }
  },
  outputs: {
    activities: {
      type: 'array',
      description: 'Activities, newest first',
      items: { type: 'object', properties: FRESHSERVICE_ACTIVITY_PROPERTIES },
    },
    nextToken: {
      type: 'string',
      description: 'Pass as startToken to read older entries, or null at the end',
      nullable: true,
    },
  },
}
