import { duoRequest } from '@/tools/duo/request'
import type { DuoEnrollUserParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoFields, duoInteger, readDuoString } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoEnrollUserTool: ToolConfig<DuoEnrollUserParams, ToolResponse> = {
  id: 'duo_enroll_user',
  name: 'Duo Enroll User',
  description: 'Create a user and email them a link to enroll their first device.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    username: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Username',
    },
    email: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Email address the enrollment link goes to',
    },
    validSecs: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Seconds the link works, up to 2592000 (30 days)',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: '/admin/v1/users/enroll',
    body: duoFields({
      username: params.username,
      email: params.email,
      valid_secs: duoInteger(params.validSecs, 'Valid seconds', {
        min: 1,
        max: 2592000,
      })?.toString(),
    }),
  })),
  transformResponse: async (response) => {
    return { success: true, output: { enrollmentCodeSecret: await readDuoString(response) } }
  },
  outputs: {
    enrollmentCodeSecret: {
      type: 'string',
      description: 'Enrollment code. Anyone with it can enroll as this person',
    },
  },
}
