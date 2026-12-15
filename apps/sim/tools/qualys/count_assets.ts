import { ErrorExtractorId } from '@/tools/error-extractors'
import type { QualysCountAssetsParams, QualysCountAssetsResponse } from '@/tools/qualys/types'
import {
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
  qualysAssetFilterParams,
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
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    ...qualysAssetFilterParams(
      'Filters using CSAM field tokens and operators; leave empty to count every asset'
    ),
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      domain: params.domain,
      filters: params.filters,
      filterOperation: params.filterOperation,
    }),
  },

  outputs: {
    count: { type: 'number', nullable: true, description: 'Assets that match' },
  },
}
