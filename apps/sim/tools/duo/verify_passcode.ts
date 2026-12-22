import { DUO_PASSCODE_OUTPUTS } from '@/tools/duo/records'
import type { DuoVerifyPasscodeParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoOptionalText, duoPerson, duoText } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { InternalToolConfig, ToolResponse } from '@/tools/types'

export const duoVerifyPasscodeTool: InternalToolConfig<DuoVerifyPasscodeParams, ToolResponse> = {
  id: 'duo_verify_passcode',
  name: 'Duo Verify Passcode',
  description:
    'Check a passcode a person gives you, from Duo Mobile, a hardware token, or a text. Duo also accepts a bypass code here and does not say which it was, so this shows the person has a working code, not that they approved anything. Needs an Auth API credential.',
  version: '1.0.0',
  effect: 'write',
  // Sim's Duo operation answers {success: false, error} with Duo's reason already described.
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,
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
    passcodeSecret: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Passcode to check, as text so a leading zero is kept',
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
      person: duoPerson(params),
      ipAddress: duoOptionalText(params.ipAddress),
      factor: 'passcode',
      passcode: duoText(params.passcodeSecret, 'Passcode'),
    }),
  },
  outputs: DUO_PASSCODE_OUTPUTS,
  dryRunOutput: () => ({ accepted: false, checked: false, result: 'not_prompted' }),
}
