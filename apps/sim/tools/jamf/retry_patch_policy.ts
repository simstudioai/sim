import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfRetryPatchPolicyParams, JamfRetryPatchPolicyResponse } from '@/tools/jamf/types'
import {
  JAMF_PATCH_POLICY_ID_PARAM,
  jamfAuthParams,
  jamfConfirmParam,
  jamfId,
  jamfList,
  jamfOAuth,
  jamfUrl,
  jamfWriteRequest,
  requireJamfConfirmation,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

function retryDeviceIds(value: unknown): string[] {
  return jamfList(value, 'Device IDs').map((id) => jamfId(id, 'Each device ID'))
}

export const jamfRetryPatchPolicyTool: ToolConfig<
  JamfRetryPatchPolicyParams,
  JamfRetryPatchPolicyResponse
> = {
  id: 'jamf_retry_patch_policy',
  name: 'Jamf Retry Patch Policy',
  description:
    'Queue another attempt of a patch policy on the listed Macs, usually the ones where it failed, after explicit confirmation. Jamf does not say whether the retry runs at once or at the next check-in',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    ...JAMF_PATCH_POLICY_ID_PARAM,
    deviceIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated Jamf Pro computer IDs to retry',
    },
    ...jamfConfirmParam,
  },
  request: {
    ...jamfWriteRequest,
    method: 'POST',
    url: (params) => {
      requireJamfConfirmation(params.confirmAction)
      return jamfUrl(
        params.instanceUrl,
        'api',
        `/v2/patch-policies/${jamfId(params.patchPolicyId, 'Patch policy ID')}/logs/retry`
      )
    },
    body: (params) => ({ deviceIds: retryDeviceIds(params.deviceIds) }),
  },
  // Jamf answers 204 with no body, so the output repeats what was sent.
  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      accepted: true,
      patchPolicyId: jamfId(params?.patchPolicyId, 'Patch policy ID'),
      deviceIds: retryDeviceIds(params?.deviceIds),
    },
  }),
  outputs: {
    accepted: {
      type: 'boolean',
      description: 'Jamf Pro accepted the retry; Jamf does not document when it runs',
    },
    patchPolicyId: { type: 'string', description: 'Patch policy ID' },
    deviceIds: {
      type: 'array',
      description: 'Computer IDs the retry was queued for',
      items: { type: 'string', description: 'Jamf Pro computer ID' },
    },
  },
}
