import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfGetPatchDefinitionsParams,
  JamfGetPatchDefinitionsResponse,
} from '@/tools/jamf/types'
import {
  JAMF_TOTAL_OUTPUT,
  jamfAuthParams,
  jamfId,
  jamfIdText,
  jamfOAuth,
  jamfOptionalRecords,
  jamfPage,
  jamfPageParams,
  jamfPatchTitleIdParam,
  jamfReadRequest,
  jamfUrl,
  readJamfPage,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developer.jamf.com/jamf-pro/reference/get_v3-patch-software-title-configurations-id-definitions */
export const jamfGetPatchDefinitionsTool: ToolConfig<
  JamfGetPatchDefinitionsParams,
  JamfGetPatchDefinitionsResponse
> = {
  id: 'jamf_get_patch_definitions',
  name: 'Jamf Get Patch Definitions',
  description:
    'List the versions of a patch title with the macOS each needs, whether it restarts the Mac, and the apps that must quit before it installs',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: { ...jamfAuthParams, ...jamfPatchTitleIdParam, ...jamfPageParams },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v3/patch-software-title-configurations/${jamfId(params.titleId, 'Title ID')}/definitions`,
        jamfPage(params)
      ),
  },
  transformResponse: async (response) => {
    const { results, totalCount } = await readJamfPage(response)
    return {
      success: true,
      output: {
        definitions: results.map((entry) => ({
          version: toStringOrNull(entry.version),
          minimumOperatingSystem: toStringOrNull(entry.minimumOperatingSystem),
          releaseDate: toStringOrNull(entry.releaseDate),
          rebootRequired: toBooleanOrNull(entry.rebootRequired),
          killApps: jamfOptionalRecords(entry.killApps).map((app) => ({
            appName: toStringOrNull(app.appName),
          })),
          absoluteOrderId: jamfIdText(entry.absoluteOrderId),
        })),
        totalCount,
      },
    }
  },
  outputs: {
    definitions: {
      type: 'array',
      description: 'Versions of the title on this page',
      items: {
        type: 'object',
        properties: {
          version: { type: 'string', description: 'Version', nullable: true },
          minimumOperatingSystem: {
            type: 'string',
            description: 'Oldest macOS it installs on',
            nullable: true,
          },
          releaseDate: { type: 'string', description: 'Release date', nullable: true },
          rebootRequired: {
            type: 'boolean',
            description: 'Whether installing restarts the Mac',
            nullable: true,
          },
          killApps: {
            type: 'array',
            description: 'Apps that must quit before the update installs',
            items: {
              type: 'object',
              properties: { appName: { type: 'string', description: 'App name', nullable: true } },
            },
          },
          absoluteOrderId: {
            type: 'string',
            description: "Position of the version in Jamf's ordering of the title",
            nullable: true,
          },
        },
      },
    },
    totalCount: JAMF_TOTAL_OUTPUT,
  },
}
