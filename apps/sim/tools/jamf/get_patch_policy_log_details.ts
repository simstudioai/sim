import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfGetPatchPolicyLogDetailsParams,
  JamfGetPatchPolicyLogDetailsResponse,
} from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfId,
  jamfOAuth,
  jamfOptionalRecords,
  jamfPatchPolicyIdParam,
  jamfReadRequest,
  jamfUrl,
  readJamfList,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developer.jamf.com/jamf-pro/reference/get_v2-patch-policies-id-logs-deviceid-details */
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
    ...jamfPatchPolicyIdParam,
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
    const attempts = await readJamfList(response)
    return {
      success: true,
      output: {
        attempts: attempts.map((attempt) => ({
          attemptNumber: toNumberOrNull(attempt.attemptNumber),
          actions: jamfOptionalRecords(attempt.actions).map((action) => ({
            actionOrder: toNumberOrNull(action.actionOrder),
            action: toStringOrNull(action.action),
          })),
        })),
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
