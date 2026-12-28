import { ErrorExtractorId } from '@/tools/error-extractors'
import type { CreateInboxResponse, InboxParams } from '@/tools/humanless/types'
import { HUMANLESS_AUTH, HUMANLESS_OAUTH, humanlessHeaders } from '@/tools/humanless/utils'
import type { ToolConfig } from '@/tools/types'

export const humanlessCreateInboxTool: ToolConfig<InboxParams, CreateInboxResponse> = {
  id: 'humanless_create_inbox',
  name: 'Humanless Create Inbox',
  description:
    'Create a one-hour email inbox for a staging test. Uses plan allowance or prepaid credits.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,
  oauth: HUMANLESS_OAUTH,
  params: { ...HUMANLESS_AUTH },
  request: {
    url: 'https://api.usehumanless.com/v1/identities',
    method: 'POST',
    headers: humanlessHeaders,
    body: () => ({ channels: ['email'], ttl_seconds: 3600 }),
  },
  transformResponse: async (response) => {
    const { identity_id, email, expires_at } = await response.json()
    if (!identity_id || !email || !expires_at)
      throw new Error('Incomplete Humanless inbox response')
    return { success: true, output: { identityId: identity_id, email, expiresAt: expires_at } }
  },
  outputs: {
    identityId: { type: 'string', description: 'Inbox UUID' },
    email: { type: 'string', description: 'Email address for the test' },
    expiresAt: { type: 'string', description: 'Expiration time in ISO 8601 format' },
  },
}
