import { toBooleanOrNull, toNumberOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type {
  OhSpottedMarkSignalsSeenParams,
  OhSpottedMarkSignalsSeenResponse,
} from '@/tools/ohspotted/types'
import type { ToolConfig } from '@/tools/types'

export const ohspottedMarkSignalsSeenTool: ToolConfig<
  OhSpottedMarkSignalsSeenParams,
  OhSpottedMarkSignalsSeenResponse
> = {
  id: 'ohspotted_mark_signals_seen',
  name: 'OhSpotted Mark Signals Seen',
  description: 'Mark every signal found so far as seen, on every page of your list.',
  version: '1.0.0',
  effect: 'write',

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'OhSpotted API key',
    },
  },

  request: {
    url: 'https://www.ohspotted.com/api/v1/signals/seen',
    method: 'POST',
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
        seen: toBooleanOrNull(data.seen),
        unreadTotal: toNumberOrNull(data.unread_total),
      },
    }
  },

  outputs: {
    seen: {
      type: 'boolean',
      description: 'Whether every signal is now seen',
      optional: true,
    },
    unreadTotal: {
      type: 'number',
      description: 'Unread signals left on the list',
      optional: true,
    },
  },
}
