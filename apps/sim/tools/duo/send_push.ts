import { toBooleanFromInput } from '@sim/utils/coerce'
import { DUO_CONFIRMATION_OUTPUTS } from '@/tools/duo/records'
import type { DuoSendPushParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  duoOptionalText,
  duoPerson,
  duoPushInfo,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { InternalToolConfig, ToolResponse } from '@/tools/types'

export const duoSendPushTool: InternalToolConfig<DuoSendPushParams, ToolResponse> = {
  id: 'duo_send_push',
  name: 'Duo Send Push',
  description:
    'Ask a person to confirm on their phone with Duo, and wait for the answer. Continue only when verified is true. Needs an Auth API credential.',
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
    factor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'push (Duo Mobile) or phone (phone call). Default: push',
    },
    device: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Device ID from Check Sign-In (default: auto, the first that fits)',
    },
    waitForResponse: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Wait up to a minute for the answer (default: true). When false, read the answer with Get Push Status',
    },
    pushType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Short text shown in the push in place of the default, such as Approve refund',
    },
    pushInfo: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Details to show in the push, as an object of names and values',
    },
    displayUsername: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name shown in the push instead of the Duo username',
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
      factor: params.factor || 'push',
      device: duoOptionalText(params.device) ?? 'auto',
      wait: toBooleanFromInput(params.waitForResponse) ?? true,
      pushType: duoOptionalText(params.pushType),
      pushInfo: duoPushInfo(params.pushInfo),
      displayUsername: duoOptionalText(params.displayUsername),
    }),
  },
  outputs: DUO_CONFIRMATION_OUTPUTS,
  dryRunOutput: () => ({ verified: false, prompted: false, result: 'not_prompted' }),
}
