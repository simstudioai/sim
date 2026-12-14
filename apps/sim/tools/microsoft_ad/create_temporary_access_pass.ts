import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdCreateTemporaryAccessPassParams,
  MicrosoftAdCreateTemporaryAccessPassResponse,
} from '@/tools/microsoft_ad/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const createTemporaryAccessPassTool: ToolConfig<
  MicrosoftAdCreateTemporaryAccessPassParams,
  MicrosoftAdCreateTemporaryAccessPassResponse
> = {
  id: 'microsoft_ad_create_temporary_access_pass',
  name: 'Create Azure AD Temporary Access Pass',
  description:
    "Create a Temporary Access Pass, a time-limited passcode a user signs in with to register passwordless methods or recover access. It replaces the user's existing pass. The tenant's Temporary Access Pass policy must be enabled, and the signed-in user needs Authentication Administrator or Privileged Authentication Administrator.",
  version: '1.0.0',
  effect: 'write',
  errorExtractor: 'nested-error-object',
  oauth: {
    required: true,
    provider: 'microsoft-ad',
  },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Microsoft Graph API access token',
    },
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID or user principal name to create the pass for',
    },
    lifetimeInMinutes: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        "How long the pass is valid, from 10 to 43200 minutes (30 days). Defaults to the tenant policy's lifetime.",
    },
    isUsableOnce: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the pass can be used only once. Defaults to the tenant policy.',
    },
    startDateTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'When the pass becomes usable, as an ISO 8601 timestamp. Defaults to now.',
    },
  },
  request: {
    url: (params) => {
      const userId = params.userId?.trim()
      if (!userId) throw new Error('User ID is required')
      return microsoftGraphUrl(
        `/v1.0/users/${safeUrlPathSegment(userId, 'userId')}/authentication/temporaryAccessPassMethods`
      )
    },
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = {}
      if (params.lifetimeInMinutes !== undefined) body.lifetimeInMinutes = params.lifetimeInMinutes
      if (params.isUsableOnce !== undefined) body.isUsableOnce = params.isUsableOnce
      const startDateTime = params.startDateTime?.trim()
      if (startDateTime) body.startDateTime = startDateTime
      return body
    },
  },
  transformResponse: async (response: Response) => {
    const pass = await response.json()
    return {
      success: true,
      output: {
        id: pass.id ?? null,
        temporaryAccessPass: pass.temporaryAccessPass ?? null,
        startDateTime: pass.startDateTime ?? null,
        lifetimeInMinutes: pass.lifetimeInMinutes ?? null,
        isUsableOnce: pass.isUsableOnce ?? null,
        isUsable: pass.isUsable ?? null,
        methodUsabilityReason: pass.methodUsabilityReason ?? null,
      },
    }
  },
  outputs: {
    id: { type: 'string', description: 'ID of the Temporary Access Pass method' },
    temporaryAccessPass: {
      type: 'string',
      description:
        'The passcode. Microsoft returns it only when the pass is created. Like every tool output it appears in workflow outputs and run history, and is sent to the model when an agent calls this tool.',
    },
    startDateTime: { type: 'string', description: 'When the pass becomes usable' },
    lifetimeInMinutes: { type: 'number', description: 'How long the pass is valid, in minutes' },
    isUsableOnce: { type: 'boolean', description: 'Whether the pass can be used only once' },
    isUsable: { type: 'boolean', description: 'Whether the pass can be used now' },
    methodUsabilityReason: {
      type: 'string',
      description: 'Why the pass is or is not usable, such as EnabledByPolicy or NotYetValid',
    },
  },
}
