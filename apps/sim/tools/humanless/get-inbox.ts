import { ErrorExtractorId } from '@/tools/error-extractors'
import type { GetInboxParams, GetInboxResponse } from '@/tools/humanless/types'
import {
  HUMANLESS_AUTH,
  HUMANLESS_OAUTH,
  humanlessHeaders,
  inboxUrl,
} from '@/tools/humanless/utils'
import type { ToolConfig } from '@/tools/types'

export const humanlessGetInboxTool: ToolConfig<GetInboxParams, GetInboxResponse> = {
  id: 'humanless_get_inbox',
  name: 'Humanless Get Identity Status',
  description: 'Check identity status, channels, expiry and approval policy before an agent task.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,
  oauth: HUMANLESS_OAUTH,
  params: {
    ...HUMANLESS_AUTH,
    identityId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Humanless identity UUID',
    },
  },
  request: {
    url: (params) => inboxUrl(params.identityId),
    method: 'GET',
    headers: humanlessHeaders,
  },
  transformResponse: async (response) => {
    const { status, expires_at, channels, paused, require_approval } = await response.json()
    if (!Array.isArray(channels) || !['active', 'expired', 'deleted'].includes(status))
      throw new Error('Expected a Humanless identity')
    return {
      success: true,
      output: {
        status,
        expiresAt: expires_at ?? null,
        hasEmail: channels.includes('email'),
        hasSms: channels.includes('sms'),
        hasTotp: channels.includes('totp'),
        paused: Boolean(paused),
        requiresApproval: typeof require_approval === 'boolean' ? require_approval : null,
      },
    }
  },
  outputs: {
    hasEmail: { type: 'boolean', description: 'Email channel enabled' },
    hasSms: { type: 'boolean', description: 'SMS channel enabled' },
    hasTotp: { type: 'boolean', description: 'TOTP channel enabled' },
    paused: { type: 'boolean', description: 'Identity reported as paused' },
    requiresApproval: {
      type: 'boolean',
      description: 'Owner approval required for incoming codes, or null if unknown',
      nullable: true,
    },
    status: { type: 'string', description: 'Identity status (active, expired, or deleted)' },
    expiresAt: {
      type: 'string',
      description: 'Expiration time, or null for a persistent identity',
      nullable: true,
    },
  },
}
