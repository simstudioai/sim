import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowSendEventsParams,
  ServiceNowSendEventsResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  isRecord,
  normalizeInstanceUrl,
  throwServiceNowError,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const sendEventsTool: ToolConfig<ServiceNowSendEventsParams, ServiceNowSendEventsResponse> =
  {
    id: 'servicenow_send_events',
    name: 'Send ServiceNow Events',
    description:
      'Push one or more monitoring events into Event Management (the em_event table) in a single call, where ServiceNow de-duplicates them into alerts and binds them to CIs by node. Requires the evt_mgmt_integration role. ServiceNow does not document the response body, so this returns only whether the call succeeded and its HTTP status.',
    version: '1.0.0',
    effect: 'write',
    oauth: SERVICENOW_CREDENTIAL_OAUTH,

    params: {
      ...authParams,
      records: {
        type: 'json',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Events as a JSON array of objects. Fields: source (event source type, e.g. SCOM), event_class (instance of the source), node (host name, FQDN, IP, or MAC; binds the event to a CI), resource (device or application, e.g. "Disk C:"), metric_name, type, message_key (de-duplication key; defaults to source+node+type+resource+metric_name), severity ("0" Clear, "1" Critical to "5" OK), description, additional_info (stringified JSON of extra key/values), time_of_event (GMT, yyyy-MM-dd HH:mm:ss), resolution_state ("New" or "Closing").',
      },
    },

    request: {
      url: (params) => `${normalizeInstanceUrl(params.instanceUrl)}/api/global/em/jsonv2`,
      method: 'POST',
      headers: (params) => buildServiceNowHeaders(params, { json: true }),
      body: (params) => {
        const raw = params.records
        const records: unknown = typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : raw
        if (!Array.isArray(records) || records.length === 0 || !records.every(isRecord)) {
          throw new Error('records must be a non-empty JSON array of event objects')
        }
        return { records }
      },
    },

    /** ServiceNow documents no response body for this endpoint, so a success is never parsed. */
    transformResponse: async (response: Response) => {
      if (!response.ok) await throwServiceNowError(response)
      return { success: true, output: { success: true, status: response.status } }
    },

    outputs: {
      success: { type: 'boolean', description: 'Whether ServiceNow accepted the events' },
      status: { type: 'number', description: 'HTTP status code ServiceNow answered with' },
    },
  }
