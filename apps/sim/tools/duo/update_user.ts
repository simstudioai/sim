import { DUO_USER_PROPERTIES, mapDuoUser } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoUpdateUserParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoChanges, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoUpdateUserTool: ToolConfig<DuoUpdateUserParams, ToolResponse> = {
  id: 'duo_update_user',
  name: 'Duo Update User',
  description:
    'Change a Duo user. Fields left blank keep their value. Setting status to bypass turns MFA off for them.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Duo user ID, starting with DU',
    },
    newUsername: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New username, to rename them',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email address',
    },
    realname: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Display name',
    },
    firstname: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'First name',
    },
    lastname: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Last name',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'active (must do MFA), bypass (signs in WITHOUT MFA), disabled (cannot sign in), or locked out. Duo refuses disabled for users synced from Active Directory or Entra ID, and active for users their directory sync disabled: disable those in the directory, or delete them in Duo',
    },
    notes: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Notes shown in the Duo Admin Panel',
    },
    alias1: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'First username alias',
    },
    alias2: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Second username alias',
    },
    alias3: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Third username alias',
    },
    alias4: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Fourth username alias',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}`,
    body: duoChanges({
      username: params.newUsername,
      email: params.email,
      realname: params.realname,
      firstname: params.firstname,
      lastname: params.lastname,
      status: params.status,
      notes: params.notes,
      alias1: params.alias1,
      alias2: params.alias2,
      alias3: params.alias3,
      alias4: params.alias4,
    }),
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return { success: true, output: { user: mapDuoUser(record) } }
  },
  outputs: {
    user: {
      type: 'object',
      description: 'The user',
      properties: DUO_USER_PROPERTIES,
    },
  },
}
