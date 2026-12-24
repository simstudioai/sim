import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FamulorCreateCallParams, FamulorCreateCallResponse } from '@/tools/famulor/types'
import {
  FAMULOR_AUTH_PARAMS,
  FAMULOR_CALL_OUTPUT_PROPERTIES,
  FAMULOR_OAUTH,
  famulorJsonHeaders,
  famulorUrl,
  mapFamulorCall,
  optionalText,
  parseFamulorBoolean,
  parseFamulorJsonObject,
} from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'

const E164 = /^\+[1-9]\d{6,14}$/

export const famulorCreateCallTool: ToolConfig<FamulorCreateCallParams, FamulorCreateCallResponse> =
  {
    id: 'famulor_create_call',
    name: 'Famulor Start Outbound Call',
    description:
      'Start an outbound phone call with a Famulor assistant to a phone number in E.164 format. Returns the queued call; use Get Call to read the result later.',
    version: '1.0.0',
    effect: 'write',
    oauth: FAMULOR_OAUTH,
    errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

    params: {
      ...FAMULOR_AUTH_PARAMS,
      assistantId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Assistant that runs the call. Must be active',
      },
      toNumber: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Destination phone number in E.164 format, e.g. +493012345678',
      },
      phoneNumberId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Caller ID: one of your phone number IDs. Defaults to the number assigned to the assistant',
      },
      lead: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description: 'Contact context as a JSON object, e.g. {"name": "Max", "custom_fields": {}}',
      },
      variables: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description: 'Per-call variable values as a JSON object',
      },
      waitForCapacity: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Wait up to 15 minutes if capacity prevents the call from starting. The response is then a scheduled callback instead of a call',
      },
    },

    request: {
      url: (params) => famulorUrl(params, '/calls'),
      method: 'POST',
      headers: (params) => famulorJsonHeaders(params.accessToken),
      body: (params) => {
        const assistantId = optionalText(params.assistantId)
        if (!assistantId) throw new Error('Assistant ID is required')
        const toNumber = (optionalText(params.toNumber) ?? '').replace(/[\s()-]/g, '')
        if (!E164.test(toNumber)) {
          throw new Error('To Number must be a phone number in E.164 format, e.g. +493012345678')
        }
        const body: Record<string, unknown> = { assistant_id: assistantId, to_number: toNumber }
        const phoneNumberId = optionalText(params.phoneNumberId)
        if (phoneNumberId) body.phone_number_id = phoneNumberId
        const lead = parseFamulorJsonObject(params.lead, 'Lead')
        if (lead) body.lead = lead
        const variables = parseFamulorJsonObject(params.variables, 'Variables')
        if (variables) body.variables = variables
        const wait = parseFamulorBoolean(params.waitForCapacity, 'Wait For Capacity')
        if (wait !== undefined) body.wait_for_capacity = wait
        return body
      },
    },

    transformResponse: async (response) => {
      const data = toRecord(toRecord(await response.json()).data)
      // 202: waiting for capacity, no call exists yet; data is {queued, scheduled_callback_id}.
      const queued = response.status === 202 || data.queued === true
      return {
        success: true,
        output: {
          call: queued ? null : mapFamulorCall(data),
          queued: queued || toBooleanOrNull(data.queued) === true,
          scheduledCallbackId: toStringOrNull(data.scheduled_callback_id),
        },
      }
    },

    outputs: {
      call: {
        type: 'object',
        description:
          'The created call (status queued), null when the request was queued for capacity',
        nullable: true,
        properties: FAMULOR_CALL_OUTPUT_PROPERTIES,
      },
      queued: {
        type: 'boolean',
        description: 'True when the call is waiting for capacity and no call ID exists yet',
      },
      scheduledCallbackId: {
        type: 'string',
        description: 'Scheduled callback ID when the request is waiting for capacity',
        nullable: true,
      },
    },
  }
