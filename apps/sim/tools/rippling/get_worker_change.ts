import type { RipplingGetWorkerChangeParams } from '@/tools/rippling/types'
import { WORKER_CHANGE_OUTPUT_PROPERTIES } from '@/tools/rippling/types'
import { pickOutputFields } from '@/tools/rippling/utils'
import { RIPPLING_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const ripplingGetWorkerChangeTool: ToolConfig<RipplingGetWorkerChangeParams> = {
  id: 'rippling_get_worker_change',
  name: 'Rippling Get Worker Change',
  description:
    'Get one worker change event by its change event ID (not the worker ID). Beta: needs the Worker Changes API entitlement from Rippling and the worker-changes.read scope. Rippling documents expand (worker, changed_by) only for List Worker Changes, so it is unverified on this read.',
  version: '1.0.0',
  effect: 'read',
  oauth: RIPPLING_CREDENTIAL_OAUTH,
  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Rippling API key',
    },
    id: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Change event ID, the id of an event from List Worker Changes',
    },
    expand: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated objects to expand: worker, changed_by',
    },
  },
  request: {
    url: (params) => {
      const base = `https://rest.ripplingapis.com/worker-changes/${safeUrlPathSegment(params.id, 'id')}/`
      return params.expand ? `${base}?expand=${encodeURIComponent(params.expand)}` : base
    },
    method: 'GET',
    headers: (params) => ({ Authorization: `Bearer ${params.apiKey}`, Accept: 'application/json' }),
  },
  transformResponse: async (response: Response) => {
    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Rippling API error (${response.status}): ${errorText}`)
    }
    const data = await response.json()
    return {
      success: true,
      output: {
        ...pickOutputFields(data, WORKER_CHANGE_OUTPUT_PROPERTIES),
        changes: Array.isArray(data.changes) ? data.changes : [],
      },
    }
  },
  outputs: WORKER_CHANGE_OUTPUT_PROPERTIES,
}
