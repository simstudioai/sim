import { ErrorExtractorId } from '@/tools/error-extractors'
import { QUALYS_CSAM_ASSET_OUTPUT_PROPERTIES } from '@/tools/qualys/outputs'
import type { QualysGetAssetParams, QualysGetAssetResponse } from '@/tools/qualys/types'
import { QUALYS_CREDENTIAL_OAUTH, QUALYS_CREDENTIAL_PARAMS } from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysGetAssetTool: InternalToolConfig<QualysGetAssetParams, QualysGetAssetResponse> =
  {
    id: 'qualys_get_asset',
    name: 'Qualys Get Asset',
    description:
      'Get one asset from the Qualys CyberSecurity Asset Management inventory by its asset ID.',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

    oauth: QUALYS_CREDENTIAL_OAUTH,

    params: {
      ...QUALYS_CREDENTIAL_PARAMS,
      assetId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: "CSAM asset ID, from Search Assets or a host detection's assetId",
      },
      includeSoftware: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Include installed software (much longer output)',
      },
    },

    operation: {
      input: (params) => ({
        accessToken: params.accessToken,
        domain: params.domain,
        assetId: params.assetId,
        includeSoftware: params.includeSoftware,
      }),
    },

    outputs: {
      asset: {
        type: 'object',
        description: 'The asset',
        properties: QUALYS_CSAM_ASSET_OUTPUT_PROPERTIES,
      },
    },
  }
