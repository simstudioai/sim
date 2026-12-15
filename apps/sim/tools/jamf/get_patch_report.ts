import { toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfGetPatchReportParams, JamfGetPatchReportResponse } from '@/tools/jamf/types'
import {
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfId,
  jamfIdText,
  jamfOAuth,
  jamfPage,
  jamfPageParams,
  jamfPatchTitleIdParam,
  jamfReadRequest,
  jamfRsql,
  jamfText,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

/** The report filters only on `version`, with `==` or `!=`. */
function versionFilter(params: JamfGetPatchReportParams): string | undefined {
  if (jamfText(params.version) && jamfText(params.notVersion)) {
    throw new Error('Enter a version or a version to exclude, not both')
  }
  return jamfRsql([
    ['version', '==', params.version],
    ['version', '!=', params.notVersion],
  ])
}

/** @see https://developer.jamf.com/jamf-pro/reference/get_v3-patch-software-title-configurations-id-patch-report */
export const jamfGetPatchReportTool: ToolConfig<
  JamfGetPatchReportParams,
  JamfGetPatchReportResponse
> = {
  id: 'jamf_get_patch_report',
  name: 'Jamf Get Patch Report',
  description:
    'List the installed version of a patch title on each Mac. To find the Macs behind, pass the latest version from Get Patch Summary as Not Version',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    ...jamfPatchTitleIdParam,
    version: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only Macs on exactly this version',
    },
    notVersion: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only Macs on any other version, such as the latest version',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort as field:asc or field:desc, for example computerName:asc',
    },
    ...jamfPageParams,
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v3/patch-software-title-configurations/${jamfId(params.titleId, 'Title ID')}/patch-report`,
        { filter: versionFilter(params), sort: jamfText(params.sort), ...jamfPage(params) }
      ),
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return {
      success: true,
      output: {
        patchReport: results.map((entry) => ({
          computerName: toStringOrNull(entry.computerName),
          deviceId: jamfIdText(entry.deviceId),
          username: toStringOrNull(entry.username),
          operatingSystemVersion: toStringOrNull(entry.operatingSystemVersion),
          lastCheckIn: toStringOrNull(entry.lastCheckIn),
          buildingName: toStringOrNull(entry.buildingName),
          departmentName: toStringOrNull(entry.departmentName),
          siteName: toStringOrNull(entry.siteName),
          version: toStringOrNull(entry.version),
        })),
        totalCount,
      },
    }
  },
  outputs: {
    patchReport: {
      type: 'array',
      description: 'Macs on this page, with their installed version',
      items: {
        type: 'object',
        properties: {
          computerName: { type: 'string', description: 'Computer name', nullable: true },
          deviceId: { type: 'string', description: 'Jamf Pro computer ID', nullable: true },
          username: { type: 'string', description: 'Assigned username', nullable: true },
          operatingSystemVersion: { type: 'string', description: 'macOS version', nullable: true },
          lastCheckIn: { type: 'string', description: 'Last check-in time', nullable: true },
          buildingName: { type: 'string', description: 'Building', nullable: true },
          departmentName: { type: 'string', description: 'Department', nullable: true },
          siteName: { type: 'string', description: 'Site', nullable: true },
          version: {
            type: 'string',
            description: 'Installed version of the title',
            nullable: true,
          },
        },
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
