import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListPatchPoliciesParams, JamfListPatchPoliciesResponse } from '@/tools/jamf/types'
import {
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfId,
  jamfIdText,
  jamfOAuth,
  jamfPage,
  jamfPageParams,
  jamfReadRequest,
  jamfRsql,
  jamfText,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfListPatchPoliciesTool: ToolConfig<
  JamfListPatchPoliciesParams,
  JamfListPatchPoliciesResponse
> = {
  id: 'jamf_list_patch_policies',
  name: 'Jamf List Patch Policies',
  description:
    'List patch policies with their target version and how many Macs are pending, completed, deferred, or failed',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    titleConfigurationId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only policies for this patch title configuration ID',
    },
    policyEnabled: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only enabled (true) or only disabled (false) policies',
    },
    ...jamfPageParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) => {
      const titleId = jamfText(params.titleConfigurationId)
      return jamfUrl(params.instanceUrl, 'api', '/v2/patch-policies', {
        filter: jamfRsql([
          [
            'softwareTitleConfigurationId',
            '==',
            titleId && jamfId(titleId, 'Title configuration ID'),
          ],
          [
            'policyEnabled',
            '==',
            typeof params.policyEnabled === 'boolean' ? params.policyEnabled : undefined,
          ],
        ]),
        ...jamfPage(params),
      })
    },
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return {
      success: true,
      output: {
        patchPolicies: results.map((entry) => ({
          id: jamfIdText(entry.id),
          policyName: toStringOrNull(entry.policyName),
          policyEnabled: toBooleanOrNull(entry.policyEnabled),
          policyTargetVersion: toStringOrNull(entry.policyTargetVersion),
          policyDeploymentMethod: toStringOrNull(entry.policyDeploymentMethod),
          softwareTitle: toStringOrNull(entry.softwareTitle),
          softwareTitleConfigurationId: jamfIdText(entry.softwareTitleConfigurationId),
          pending: toNumberOrNull(entry.pending),
          completed: toNumberOrNull(entry.completed),
          deferred: toNumberOrNull(entry.deferred),
          failed: toNumberOrNull(entry.failed),
        })),
        totalCount,
      },
    }
  },
  outputs: {
    patchPolicies: {
      type: 'array',
      description: 'Patch policies on this page',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Patch policy ID' },
          policyName: { type: 'string', description: 'Name' },
          policyEnabled: { type: 'boolean', description: 'Whether the policy is enabled' },
          policyTargetVersion: { type: 'string', description: 'Version the policy installs' },
          policyDeploymentMethod: { type: 'string', description: 'How the policy installs' },
          softwareTitle: { type: 'string', description: 'Software title' },
          softwareTitleConfigurationId: {
            type: 'string',
            description: 'Patch title configuration ID',
          },
          pending: { type: 'number', description: 'Macs still to install it' },
          completed: { type: 'number', description: 'Macs that installed it' },
          deferred: { type: 'number', description: 'Macs where the user deferred it' },
          failed: { type: 'number', description: 'Macs where it failed' },
        },
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
