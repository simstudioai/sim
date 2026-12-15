import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfGetPatchPolicyLogDetailsParams,
  JamfGetPatchPolicyLogDetailsResponse,
} from '@/tools/jamf/types'
import {
  JAMF_PATCH_POLICY_ID_PARAM,
  jamfAuthParams,
  jamfId,
  jamfOAuth,
  jamfReadRequest,
  jamfUrl,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfGetPatchPolicyLogDetailsTool: ToolConfig<
  JamfGetPatchPolicyLogDetailsParams,
  JamfGetPatchPolicyLogDetailsResponse
> = {
  id: 'jamf_get_patch_policy_log_details',
  name: 'Jamf Get Patch Policy Log Details',
  description: 'List what happened in each attempt of a patch policy on one Mac',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    ...JAMF_PATCH_POLICY_ID_PARAM,
    computerId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Jamf Pro computer ID (a number)',
    },
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v2/patch-policies/${jamfId(params.patchPolicyId, 'Patch policy ID')}/logs/${jamfId(params.computerId, 'Computer ID')}/details`
      ),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    if (!Array.isArray(body)) throw new Error('Jamf Pro returned an unexpected response')
    return {
      success: true,
      output: {
        attempts: body.map((entry) => {
          const attempt = toRecord(entry)
          return {
            attemptNumber: toNumberOrNull(attempt.attemptNumber),
            actions: toArray(attempt.actions).map((item) => {
              const action = toRecord(item)
              return {
                actionOrder: toNumberOrNull(action.actionOrder),
                action: toStringOrNull(action.action),
              }
            }),
          }
        }),
      },
    }
  },
  outputs: {
    attempts: {
      type: 'array',
      description: 'Attempts on the Mac',
      items: {
        type: 'object',
        properties: {
          attemptNumber: { type: 'number', description: 'Attempt number', nullable: true },
          actions: {
            type: 'array',
            description: 'Steps of the attempt, in order',
            items: {
              type: 'object',
              properties: {
                actionOrder: { type: 'number', description: 'Step number', nullable: true },
                action: { type: 'string', description: 'What the step did', nullable: true },
              },
            },
          },
        },
      },
    },
  },
}
