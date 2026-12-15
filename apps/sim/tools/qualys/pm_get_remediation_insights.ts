import type {
  QualysGetRemediationInsightsParams,
  QualysGetRemediationInsightsResponse,
} from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmGetRemediationInsightsTool: InternalToolConfig<
  QualysGetRemediationInsightsParams,
  QualysGetRemediationInsightsResponse
> = {
  id: 'qualys_pm_get_remediation_insights',
  name: 'Qualys Get Remediation Insights',
  description:
    "Find which patches fix given vulnerabilities on given devices. Pair each host detection's assetId with its QID.",
  version: '1.0.0',
  effect: 'read',

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    pairs: {
      type: 'array',
      required: true,
      visibility: 'user-or-llm',
      description: "Device and QID pairs, up to 100; assetId is the host detection's assetId",
      items: {
        type: 'object',
        properties: { assetId: { type: 'number' }, qid: { type: 'number' } },
        required: ['assetId', 'qid'],
      },
    },
  },

  operation: {
    input: (params) => ({
      operation: 'qualys_pm_get_remediation_insights',
      accessToken: params.accessToken,
      domain: params.domain,
      pairs: params.pairs,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysGetRemediationInsightsResponse>(
    'Failed to get Qualys remediation insights'
  ),

  outputs: {
    insights: {
      type: 'array',
      description: 'One entry per device and QID pair',
      items: {
        type: 'object',
        properties: {
          qid: { type: 'number', nullable: true, description: 'QID' },
          qidTitle: { type: 'string', nullable: true, description: 'QID title' },
          assetId: { type: 'number', nullable: true, description: 'Asset ID' },
          assetUuid: { type: 'string', nullable: true, description: 'Asset UUID' },
          assetName: { type: 'string', nullable: true, description: 'Device name' },
          assetPlatform: { type: 'string', nullable: true, description: 'Device platform' },
          assetOperatingSystem: { type: 'string', nullable: true, description: 'Operating system' },
          assetLicenseStatus: {
            type: 'string',
            nullable: true,
            description: 'Patch Management license status of the device',
          },
          statusMessage: {
            type: 'string',
            nullable: true,
            description: 'Why no patch was found, when none was',
          },
          patches: {
            type: 'array',
            description: 'Patches that fix the QID on the device',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', nullable: true, description: 'Qualys patch ID' },
                title: { type: 'string', nullable: true, description: 'Patch title' },
                category: { type: 'string', nullable: true, description: 'Patch category' },
                vendorSeverity: { type: 'string', nullable: true, description: 'Vendor severity' },
                kb: { type: 'string', nullable: true, description: 'Microsoft KB number' },
                bulletin: { type: 'string', nullable: true, description: 'Vendor bulletin' },
                associatedQids: {
                  type: 'array',
                  description: 'QIDs the patch fixes',
                  items: { type: 'string' },
                },
                cve: {
                  type: 'array',
                  description: 'CVEs the patch fixes',
                  items: { type: 'string' },
                },
                downloadMethod: {
                  type: 'string',
                  nullable: true,
                  description: 'How the agent gets it',
                },
              },
            },
          },
        },
      },
    },
    count: { type: 'number', description: 'Entries returned' },
  },
}
