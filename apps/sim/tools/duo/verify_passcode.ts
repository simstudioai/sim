import type { DuoVerifyPasscodeParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_CONFIRMATION_OUTPUTS, DUO_OAUTH } from '@/tools/duo/utils'
import type { InternalToolConfig, ToolResponse } from '@/tools/types'

export const duoVerifyPasscodeTool: InternalToolConfig<DuoVerifyPasscodeParams, ToolResponse> = {
  id: 'duo_verify_passcode',
  name: 'Duo Verify Passcode',
  description:
    'Check a passcode a person gives you, from Duo Mobile, a hardware token, a text, or a bypass code. Uses it up. Needs an Auth API credential.',
  version: '1.0.0',
  effect: 'write',
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    username: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Duo username or alias of the person. Provide this or userId',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Duo user ID of the person. Provide this or username',
    },
    passcode: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Passcode to check',
    },
    ipAddress: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "The person's IP address, for policies based on network or location",
    },
  },
  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      domain: params.domain,
      providerWorkspaceId: params.providerWorkspaceId,
      username: params.username,
      userId: params.userId,
      ipAddress: params.ipAddress,
      factor: 'passcode',
      passcode: params.passcode,
    }),
  },
  outputs: DUO_CONFIRMATION_OUTPUTS,
}
