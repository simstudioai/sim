import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { duoRequest } from '@/tools/duo/request'
import type { DuoGetAccountSummaryParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoGetAccountSummaryTool: ToolConfig<DuoGetAccountSummaryParams, ToolResponse> = {
  id: 'duo_get_account_summary',
  name: 'Duo Get Account Summary',
  description:
    'Get counts of users, administrators, applications, and telephony credits, and the edition.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
  },
  request: duoRequest('GET', () => ({
    path: '/admin/v1/info/summary',
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return {
      success: true,
      output: {
        edition: toStringOrNull(record.edition),
        userCount: toNumberOrNull(record.user_count),
        userPendingDeletionCount: toNumberOrNull(record.user_pending_deletion_count),
        licensedUserCount: toNumberOrNull(record.licensed_user_count),
        adminCount: toNumberOrNull(record.admin_count),
        integrationCount: toNumberOrNull(record.integration_count),
        telephonyCreditsRemaining: toNumberOrNull(record.telephony_credits_remaining),
      },
    }
  },
  outputs: {
    edition: { type: 'string', description: 'Edition, including trials', nullable: true },
    userCount: { type: 'number', description: 'Users', nullable: true },
    userPendingDeletionCount: { type: 'number', description: 'Users in the trash', nullable: true },
    licensedUserCount: {
      type: 'number',
      description: 'User licenses (0 on Duo Free)',
      nullable: true,
    },
    adminCount: { type: 'number', description: 'Administrators', nullable: true },
    integrationCount: { type: 'number', description: 'Applications', nullable: true },
    telephonyCreditsRemaining: {
      type: 'number',
      description: 'Telephony credits left',
      nullable: true,
    },
  },
}
