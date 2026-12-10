import type {
  MicrosoftGraphDriveItem,
  OneDriveChangesResponse,
  OneDriveToolParams,
} from '@/tools/onedrive/types'
import {
  DRIVE_ID_PARAM,
  DRIVE_ITEM_SELECT,
  driveBaseUrl,
  ONEDRIVE_FILE_OUTPUT_PROPERTIES,
  toOneDriveFile,
  toParentReference,
} from '@/tools/onedrive/utils'
import { assertGraphNextPageUrl, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Accepts only a drive delta continuation. A deltaLink ends in `delta(token='…')` and a nextLink in
 * `delta?token=…`, so the last path segment is checked by prefix rather than exactly.
 */
function assertDeltaLink(link: string): string {
  const url = new URL(assertGraphNextPageUrl(link))
  const lastSegment = url.pathname.split('/').filter(Boolean).at(-1) ?? ''
  if (!/^delta(\(|$)/i.test(decodeURIComponent(lastSegment))) {
    throw new Error(
      'Change token must be a deltaLink or nextPageToken from List Changes, "latest", or a timestamp'
    )
  }
  return url.toString()
}

/**
 * Tracks what changed in a drive with `driveItem: delta`. Graph returns `@odata.nextLink` while
 * more changes remain and `@odata.deltaLink` after the last page; the deltaLink is the token for
 * the next run.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-delta
 */
export const listChangesTool: ToolConfig<OneDriveToolParams, OneDriveChangesResponse> = {
  id: 'onedrive_list_changes',
  name: 'List OneDrive Changes',
  description:
    'List files and folders created, changed, or deleted in OneDrive since a previous run (delta)',
  version: '1.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'onedrive',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the OneDrive API',
    },
    driveId: DRIVE_ID_PARAM,
    changeToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Where to start: the deltaLink or nextPageToken from a previous run, "latest" to skip existing items and only get a new deltaLink, or a timestamp such as "2026-01-01T00:00:00Z" (OneDrive for work or school only). Leave empty to list every item',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of changes per page (e.g., 50, 200)',
    },
  },

  request: {
    url: (params) => {
      const changeToken = params.changeToken?.trim()
      if (changeToken?.startsWith('https://')) return assertDeltaLink(changeToken)
      const url = new URL(`${driveBaseUrl(params.driveId)}/root/delta`)
      if (changeToken) url.searchParams.append('token', changeToken)
      url.searchParams.append('$select', `${DRIVE_ITEM_SELECT},deleted`)
      if (params.pageSize) url.searchParams.append('$top', Number(params.pageSize).toString())
      return url.toString()
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const items: Array<MicrosoftGraphDriveItem & { deleted?: unknown }> = data.value ?? []
    const deltaLink = data['@odata.deltaLink']

    return {
      success: true,
      output: {
        items: items.map((item) =>
          item.deleted
            ? {
                id: item.id,
                name: item.name ?? null,
                deleted: true as const,
                parentReference: toParentReference(item.parentReference),
              }
            : { ...toOneDriveFile(item), deleted: false as const }
        ),
        nextPageToken: getGraphNextPageUrl(data),
        deltaLink: typeof deltaLink === 'string' ? deltaLink : undefined,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the changes were listed' },
    items: {
      type: 'array',
      description:
        'Changed items. Deleted items have deleted: true and should be removed from your copy. The same item can appear more than once; use the last one',
      items: {
        type: 'object',
        properties: {
          ...ONEDRIVE_FILE_OUTPUT_PROPERTIES,
          name: {
            type: 'string',
            description: 'The file or folder name (may be missing on deleted items)',
            nullable: true,
          },
          mimeType: {
            type: 'string',
            description: 'The file MIME type (absent on deleted items)',
            optional: true,
          },
          deleted: {
            type: 'boolean',
            description:
              'Whether the item was deleted; deleted items carry only id, name, and parentReference',
          },
        },
      },
    },
    nextPageToken: {
      type: 'string',
      description: 'More changes remain: pass this as the change token to get the next page',
      optional: true,
    },
    deltaLink: {
      type: 'string',
      description:
        'All changes have been returned: save this and pass it as the change token next run',
      optional: true,
    },
  },
}
