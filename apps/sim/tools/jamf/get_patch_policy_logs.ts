import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfGetPatchPolicyLogsParams,
  JamfGetPatchPolicyLogsResponse,
} from '@/tools/jamf/types'
import {
  JAMF_PATCH_POLICY_ID_PARAM,
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfId,
  jamfIdText,
  jamfOAuth,
  jamfOneOf,
  jamfPage,
  jamfPageParams,
  jamfReadRequest,
  jamfRsql,
  jamfText,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

const STATUSES = ['UNKNOWN', 'PENDING', 'COMPLETED', 'FAILED']

export const jamfGetPatchPolicyLogsTool: ToolConfig<
  JamfGetPatchPolicyLogsParams,
  JamfGetPatchPolicyLogsResponse
> = {
  id: 'jamf_get_patch_policy_logs',
  name: 'Jamf Get Patch Policy Logs',
  description: 'List the status of one patch policy on each Mac, such as which Macs failed',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    ...JAMF_PATCH_POLICY_ID_PARAM,
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only Macs with this status: UNKNOWN, PENDING, COMPLETED, or FAILED',
    },
    computerId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this Jamf Pro computer ID (a number)',
    },
    ...jamfPageParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) => {
      const status = jamfText(params.status)
      const computerId = jamfText(params.computerId)
      return jamfUrl(
        params.instanceUrl,
        'api',
        `/v2/patch-policies/${jamfId(params.patchPolicyId, 'Patch policy ID')}/logs`,
        {
          filter: jamfRsql([
            ['statusEnum', '==', status && jamfOneOf(status.toUpperCase(), STATUSES, 'Status')],
            ['deviceId', '==', computerId && jamfId(computerId, 'Computer ID')],
          ]),
          ...jamfPage(params),
        }
      )
    },
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return {
      success: true,
      output: {
        logs: results.map((entry) => ({
          patchPolicyId: jamfIdText(entry.patchPolicyId),
          deviceId: jamfIdText(entry.deviceId),
          deviceName: toStringOrNull(entry.deviceName),
          statusCode: toNumberOrNull(entry.statusCode),
          statusEnum: toStringOrNull(entry.statusEnum),
          statusDate: toStringOrNull(entry.statusDate),
          attemptNumber: toNumberOrNull(entry.attemptNumber),
        })),
        totalCount,
      },
    }
  },
  outputs: {
    logs: {
      type: 'array',
      description: 'Per-Mac status on this page',
      items: {
        type: 'object',
        properties: {
          patchPolicyId: { type: 'string', description: 'Patch policy ID' },
          deviceId: { type: 'string', description: 'Jamf Pro computer ID' },
          deviceName: { type: 'string', description: 'Computer name' },
          statusCode: { type: 'number', description: 'Status code' },
          statusEnum: {
            type: 'string',
            description: 'Status: UNKNOWN, PENDING, COMPLETED, or FAILED',
          },
          statusDate: { type: 'string', description: 'When the status was recorded' },
          attemptNumber: { type: 'number', description: 'Attempt number' },
        },
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
