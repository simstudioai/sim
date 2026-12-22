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
  name: 'Humanless Get Inbox Status',
  description: 'Check whether a test inbox is still active before reusing it.',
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
      description: 'Inbox UUID from Create Inbox',
    },
  },
  request: {
    url: (params) => inboxUrl(params.identityId),
    method: 'GET',
    headers: humanlessHeaders,
  },
  transformResponse: async (response) => {
    const { status, expires_at, channels } = await response.json()
    if (!channels?.includes('email') || !status) throw new Error('Expected a Humanless email inbox')
    return { success: true, output: { status, expiresAt: expires_at ?? null } }
  },
  outputs: {
    status: { type: 'string', description: 'Inbox status (active, expired, or deleted)' },
    expiresAt: {
      type: 'string',
      description: 'Expiration time, or null for a persistent inbox',
      optional: true,
    },
  },
}
