import { QUALYS_PM_PATCH_OUTPUT_PROPERTIES } from '@/tools/qualys/outputs'
import type { QualysGetPatchesParams, QualysGetPatchesResponse } from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmGetPatchesTool: InternalToolConfig<
  QualysGetPatchesParams,
  QualysGetPatchesResponse
> = {
  id: 'qualys_pm_get_patches',
  name: 'Qualys Get Patch Details',
  description:
    'Get Qualys patch catalog details for patch IDs: title, vendor severity, KB, CVEs, QIDs, reboot need and supersedence.',
  version: '1.0.0',
  effect: 'read',

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    patchIds: {
      type: 'array',
      required: true,
      visibility: 'user-or-llm',
      description: 'Patch IDs, from a job or a device result (an array, or comma-separated text)',
      items: { type: 'string' },
    },
    platform: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Windows or Linux (default Windows)',
    },
  },

  operation: {
    input: (params) => ({
      operation: 'qualys_pm_get_patches',
      accessToken: params.accessToken,
      domain: params.domain,
      patchIds: params.patchIds,
      platform: params.platform,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysGetPatchesResponse>(
    'Failed to get Qualys patch details'
  ),

  outputs: {
    patches: {
      type: 'array',
      description: 'The patches',
      items: { type: 'object', properties: QUALYS_PM_PATCH_OUTPUT_PROPERTIES },
    },
    count: { type: 'number', description: 'Patches returned' },
  },
}
