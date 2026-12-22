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

/** @see https://developer.jamf.com/jamf-pro/reference/get_v2-patch-policies */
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
    titleId: {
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
      const titleId = jamfText(params.titleId)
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
          id: { type: 'string', description: 'Patch policy ID', nullable: true },
          policyName: { type: 'string', description: 'Name', nullable: true },
          policyEnabled: {
            type: 'boolean',
            description: 'Whether the policy is enabled',
            nullable: true,
          },
          policyTargetVersion: {
            type: 'string',
            description: 'Version the policy installs',
            nullable: true,
          },
          policyDeploymentMethod: {
            type: 'string',
            description: 'How the policy installs',
            nullable: true,
          },
          softwareTitle: { type: 'string', description: 'Software title', nullable: true },
          softwareTitleConfigurationId: {
            type: 'string',
            description: 'Patch title configuration ID',
            nullable: true,
          },
          pending: { type: 'number', description: 'Macs still to install it', nullable: true },
          completed: { type: 'number', description: 'Macs that installed it', nullable: true },
          deferred: {
            type: 'number',
            description: 'Macs where the user deferred it',
            nullable: true,
          },
          failed: { type: 'number', description: 'Macs where it failed', nullable: true },
        },
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
