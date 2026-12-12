import { DUO_TELEPHONY_LOG_PROPERTIES, mapDuoTelephonyLog } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoGetTelephonyLogsParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_LOG_PAGE_OUTPUTS,
  DUO_OAUTH,
  duoInteger,
  duoLogWindow,
  duoOptionalText,
  readDuoLogPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoGetTelephonyLogsTool: ToolConfig<DuoGetTelephonyLogsParams, ToolResponse> = {
  id: 'duo_get_telephony_logs',
  name: 'Duo Get Telephony Logs',
  description:
    'Read the texts and phone calls Duo sent, and the credits they used. Duo allows two requests a minute per account and holds back the last two minutes.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    mintime: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Start of the window: an ISO date, or Unix time in seconds or milliseconds',
    },
    maxtime: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'End of the window, after the start',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Events per page, 1 to 1000 (default: 100)',
    },
    nextOffset: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextOffset from the previous page',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ts:desc (newest first) or ts:asc (oldest first). Duo picks when blank',
    },
    logUsername: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only events for this exact username',
    },
  },
  request: duoRequest(
    'GET',
    (params) => ({
      path: '/admin/v2/logs/telephony',
      query: {
        ...duoLogWindow(params),
        limit: duoInteger(params.limit, 'Limit', { min: 1, max: 1000 }),
        next_offset: duoOptionalText(params.nextOffset),
        sort: duoOptionalText(params.sort),
        user: duoOptionalText(params.logUsername),
      },
    }),
    { retry: false }
  ),
  transformResponse: async (response) => {
    const { events, nextOffset, totalObjects } = await readDuoLogPage(response, 'items')
    return {
      success: true,
      output: { events: events.map(mapDuoTelephonyLog), nextOffset, totalObjects },
    }
  },
  outputs: {
    events: {
      type: 'array',
      description: 'Events',
      items: { type: 'object', properties: DUO_TELEPHONY_LOG_PROPERTIES },
    },
    ...DUO_LOG_PAGE_OUTPUTS,
  },
}
