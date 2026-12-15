import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfGetPatchSummaryParams, JamfGetPatchSummaryResponse } from '@/tools/jamf/types'
import {
  JAMF_PATCH_TITLE_ID_PARAM,
  jamfAuthParams,
  jamfId,
  jamfOAuth,
  jamfReadRequest,
  jamfUrl,
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

/** The fields Jamf documents for a patch summary; a body with none of them is not one. */
const SUMMARY_FIELDS = [
  'softwareTitleId',
  'softwareTitleConfigurationId',
  'title',
  'latestVersion',
  'releaseDate',
  'upToDate',
  'outOfDate',
  'onDashboard',
]

export const jamfGetPatchSummaryTool: ToolConfig<
  JamfGetPatchSummaryParams,
  JamfGetPatchSummaryResponse
> = {
  id: 'jamf_get_patch_summary',
  name: 'Jamf Get Patch Summary',
  description:
    'Get the latest version of a patch title and how many Macs are up to date or behind. Pass the latest version as Not Version to Get Patch Report to list the Macs behind',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: { ...jamfAuthParams, ...JAMF_PATCH_TITLE_ID_PARAM },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v3/patch-software-title-configurations/${jamfId(params.titleId, 'Title ID')}/patch-summary`
      ),
  },
  transformResponse: async (response) => {
    const summary = await readJamfRecord(response)
    if (!SUMMARY_FIELDS.some((field) => field in summary)) {
      throw new Error('Jamf Pro returned an unexpected response')
    }
    return {
      success: true,
      output: {
        summary: {
          title: toStringOrNull(summary.title),
          latestVersion: toStringOrNull(summary.latestVersion),
          releaseDate: toStringOrNull(summary.releaseDate),
          upToDate: toNumberOrNull(summary.upToDate),
          outOfDate: toNumberOrNull(summary.outOfDate),
        },
      },
    }
  },
  outputs: {
    summary: {
      type: 'object',
      description: 'Patch status of the title',
      properties: {
        title: { type: 'string', description: 'Title name', nullable: true },
        latestVersion: {
          type: 'string',
          description: 'Latest version Jamf knows of',
          nullable: true,
        },
        releaseDate: {
          type: 'string',
          description: 'When the latest version was released',
          nullable: true,
        },
        upToDate: { type: 'number', description: 'Macs on the latest version', nullable: true },
        outOfDate: {
          type: 'number',
          description: 'Macs behind the latest version',
          nullable: true,
        },
      },
    },
  },
}
