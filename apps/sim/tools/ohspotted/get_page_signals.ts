import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  OhSpottedGetPageSignalsParams,
  OhSpottedSignal,
  OhSpottedSignalsResponse,
} from '@/tools/ohspotted/types'
import { OHSPOTTED_SIGNAL_OUTPUT_PROPERTIES } from '@/tools/ohspotted/types'
import { mapOhSpottedSignal } from '@/tools/ohspotted/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const ohspottedGetPageSignalsTool: ToolConfig<
  OhSpottedGetPageSignalsParams,
  OhSpottedSignalsResponse
> = {
  id: 'ohspotted_get_page_signals',
  name: 'OhSpotted Get Page Signals',
  description:
    'Read what changed on one followed company page or job post since it was added, newest first: each signal is a change between two daily reads.',
  version: '1.0.0',
  effect: 'read',

  params: {
    pageId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Id of the followed page, returned when it was added',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Signals returned, newest first (defaults to 50, at most 100)',
    },
    unread: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'true for the signals not seen yet only (defaults to false)',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'OhSpotted API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(
        `https://www.ohspotted.com/api/v1/targets/${safeUrlPathSegment(params.pageId, 'pageId')}/signals`
      )
      if (params.limit != null) url.searchParams.set('limit', String(params.limit))
      if (params.unread != null) url.searchParams.set('unread', params.unread ? '1' : '0')
      return url.toString()
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        signals: toArray(data.signals)
          .map(mapOhSpottedSignal)
          .filter((item): item is OhSpottedSignal => item !== null),
        unreadTotal: toNumberOrNull(data.unread_total),
      },
    }
  },

  outputs: {
    signals: {
      type: 'array',
      description: 'Signals found on the page, newest first',
      optional: true,
      items: { type: 'object', properties: OHSPOTTED_SIGNAL_OUTPUT_PROPERTIES },
    },
    unreadTotal: {
      type: 'number',
      description: 'Unread signals on the page, whatever limit and unread leave out',
      optional: true,
    },
  },
}
