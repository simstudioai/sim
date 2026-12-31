import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListPoliciesParams, JamfListPoliciesResponse } from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfClassicList,
  jamfOAuth,
  jamfReadRequest,
  jamfUrl,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfListPoliciesTool: ToolConfig<JamfListPoliciesParams, JamfListPoliciesResponse> = {
  id: 'jamf_list_policies',
  name: 'Jamf List Policies',
  description: 'List the policies in Jamf Pro',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) => jamfUrl(params.instanceUrl, 'JSSResource', '/policies'),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    const policies = isRecordLike(body) ? body.policies : body
    return {
      success: true,
      output: {
        policies: jamfClassicList(policies, 'policy').map((policy) => ({
          id: toNumberOrNull(policy.id),
          name: toStringOrNull(policy.name),
        })),
      },
    }
  },
  outputs: {
    policies: {
      type: 'array',
      description: 'Policies',
      items: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Policy ID', nullable: true },
          name: { type: 'string', description: 'Policy name', nullable: true },
        },
      },
    },
  },
}
