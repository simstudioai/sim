import { QUALYS_PAGE_OUTPUTS, QUALYS_PM_PATCH_OUTPUT_PROPERTIES } from '@/tools/qualys/outputs'
import type { QualysListPatchesParams, QualysListPatchesResponse } from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmListPatchesTool: InternalToolConfig<
  QualysListPatchesParams,
  QualysListPatchesResponse
> = {
  id: 'qualys_pm_list_patches',
  name: 'Qualys List Patches',
  description:
    'List patches in Qualys Patch Management for your devices, one page at a time, with how many devices miss or have each.',
  version: '1.0.0',
  effect: 'read',

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    platform: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Windows or Linux (default Windows). Patch Management has no Mac API; Macs show up in host detections and asset inventory only.',
    },
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "QQL filter on patches, for example vendorSeverity:'Critical' AND rebootRequired:true",
    },
    havingQuery: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'QQL filter on the devices that need the patches, for example status:Enabled',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort as JSON, for example [{"vendorSeverity":"asc"}]',
    },
    pageNumber: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page to return, counting from 0 (default 0)',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Rows per page, 1 to 1000 (default 10)',
    },
  },

  operation: {
    input: (params) => ({
      operation: 'qualys_pm_list_patches',
      accessToken: params.accessToken,
      domain: params.domain,
      platform: params.platform,
      query: params.query,
      havingQuery: params.havingQuery,
      sort: params.sort,
      pageNumber: params.pageNumber,
      pageSize: params.pageSize,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysListPatchesResponse>(
    'Failed to list Qualys patches'
  ),

  outputs: {
    patches: {
      type: 'array',
      description: 'Patches in this page',
      items: {
        type: 'object',
        properties: {
          ...QUALYS_PM_PATCH_OUTPUT_PROPERTIES,
          missingCount: {
            type: 'number',
            nullable: true,
            description: 'Devices missing the patch',
          },
          installedCount: { type: 'number', nullable: true, description: 'Devices with the patch' },
        },
      },
    },
    ...QUALYS_PAGE_OUTPUTS,
  },
}
