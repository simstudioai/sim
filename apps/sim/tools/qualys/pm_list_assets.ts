import { QUALYS_PAGE_OUTPUTS, QUALYS_PM_ASSET_OUTPUT_PROPERTIES } from '@/tools/qualys/outputs'
import type { QualysListAssetsParams, QualysListAssetsResponse } from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmListAssetsTool: InternalToolConfig<
  QualysListAssetsParams,
  QualysListAssetsResponse
> = {
  id: 'qualys_pm_list_assets',
  name: 'Qualys List Patch Assets',
  description:
    'List devices in Qualys Patch Management, one page at a time, with missing and installed patch counts and last scan.',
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
      description: "QQL filter on devices, for example name:'web-01'",
    },
    havingQuery: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'QQL filter on the patches the devices have, for example appFamily:Firefox',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort as JSON, for example [{"name":"asc"}]',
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
      operation: 'qualys_pm_list_assets',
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

  transformResponse: createQualysTransformResponse<QualysListAssetsResponse>(
    'Failed to list Qualys patch assets'
  ),

  outputs: {
    assets: {
      type: 'array',
      description: 'Devices in this page',
      items: { type: 'object', properties: QUALYS_PM_ASSET_OUTPUT_PROPERTIES },
    },
    ...QUALYS_PAGE_OUTPUTS,
  },
}
