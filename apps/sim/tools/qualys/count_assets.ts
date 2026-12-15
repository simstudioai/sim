import type { QualysCountAssetsParams, QualysCountAssetsResponse } from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysCountAssetsTool: InternalToolConfig<
  QualysCountAssetsParams,
  QualysCountAssetsResponse
> = {
  id: 'qualys_count_assets',
  name: 'Qualys Count Assets',
  description:
    'Count assets in the Qualys CyberSecurity Asset Management inventory that match a filter.',
  version: '1.0.0',
  effect: 'read',

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    filters: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filters using CSAM field tokens and operators; leave empty to count every asset',
      items: {
        type: 'object',
        properties: {
          field: { type: 'string' },
          operator: { type: 'string' },
          value: { type: 'string' },
        },
        required: ['field', 'operator', 'value'],
      },
    },
    filterOperation: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'How to combine filters: AND (default) or OR',
    },
  },

  operation: {
    input: (params) => ({
      operation: 'qualys_count_assets',
      accessToken: params.accessToken,
      domain: params.domain,
      filters: params.filters,
      filterOperation: params.filterOperation,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysCountAssetsResponse>(
    'Failed to count Qualys assets'
  ),

  outputs: {
    count: { type: 'number', nullable: true, description: 'Assets that match' },
  },
}
