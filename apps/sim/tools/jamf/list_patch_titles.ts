import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfListPatchTitlesParams, JamfListPatchTitlesResponse } from '@/tools/jamf/types'
import { jamfAuthParams, jamfIdText, jamfOAuth, jamfReadRequest, jamfUrl } from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfListPatchTitlesTool: ToolConfig<
  JamfListPatchTitlesParams,
  JamfListPatchTitlesResponse
> = {
  id: 'jamf_list_patch_titles',
  name: 'Jamf List Patch Titles',
  description:
    'List every third-party software title Jamf Pro patches. Patch management cannot update macOS itself',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: { ...jamfAuthParams },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) => jamfUrl(params.instanceUrl, 'api', '/v3/patch-software-title-configurations'),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    if (!Array.isArray(body)) throw new Error('Jamf Pro returned an unexpected response')
    return {
      success: true,
      output: {
        titles: body.map((entry) => {
          const title = toRecord(entry)
          return {
            id: jamfIdText(title.id),
            displayName: toStringOrNull(title.displayName),
            softwareTitleName: toStringOrNull(title.softwareTitleName),
            softwareTitlePublisher: toStringOrNull(title.softwareTitlePublisher),
            softwareTitleId: jamfIdText(title.softwareTitleId),
            jamfOfficial: toBooleanOrNull(title.jamfOfficial),
            patchSourceName: toStringOrNull(title.patchSourceName),
            siteId: jamfIdText(title.siteId),
          }
        }),
      },
    }
  },
  outputs: {
    titles: {
      type: 'array',
      description: 'Patch software titles',
      items: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'Title configuration ID, used by the patch operations',
            nullable: true,
          },
          displayName: { type: 'string', description: 'Name shown in Jamf Pro', nullable: true },
          softwareTitleName: { type: 'string', description: 'Software title name', nullable: true },
          softwareTitlePublisher: { type: 'string', description: 'Publisher', nullable: true },
          softwareTitleId: { type: 'string', description: 'Software title ID', nullable: true },
          jamfOfficial: {
            type: 'boolean',
            description: 'Whether Jamf maintains the title',
            nullable: true,
          },
          patchSourceName: { type: 'string', description: 'Patch source', nullable: true },
          siteId: { type: 'string', description: 'Site ID', nullable: true },
        },
      },
    },
  },
}
