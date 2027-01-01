import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroAuthParams, MiroGetTokenInfoResponse } from '@/tools/miro/types'
import {
  mapUserRef,
  MIRO_AUTH_PARAMS,
  MIRO_OAUTH,
  MIRO_READ,
  miroUrl,
  USER_REF_PROPERTIES,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroGetTokenInfoTool: ToolConfig<MiroAuthParams, MiroGetTokenInfoResponse> = {
  id: 'miro_get_token_info',
  name: 'Miro Get Token Info',
  description:
    'Read the team, organization, user, and scopes of the connected Miro access token. Use the team ID to list that team’s boards.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS },
  request: {
    url: () => miroUrl('/v1/oauth-token'),
    ...MIRO_READ,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        type: String(data.type ?? ''),
        scopes: toArray(data.scopes).map(String),
        team: mapUserRef(data.team),
        organization: mapUserRef(data.organization),
        user: mapUserRef(data.user),
        createdBy: mapUserRef(data.createdBy),
      },
    }
  },
  outputs: {
    type: { type: 'string', description: 'Token type' },
    scopes: {
      type: 'array',
      description: 'Scopes granted to the token, such as boards:read and boards:write',
      items: { type: 'string' },
    },
    team: {
      type: 'json',
      description: 'Team the app is installed in',
      nullable: true,
      properties: USER_REF_PROPERTIES,
    },
    organization: {
      type: 'json',
      description: 'Organization of the team',
      nullable: true,
      properties: USER_REF_PROPERTIES,
    },
    user: {
      type: 'json',
      description: 'User the token acts as',
      nullable: true,
      properties: USER_REF_PROPERTIES,
    },
    createdBy: {
      type: 'json',
      description: 'User who installed the app and created the token',
      nullable: true,
      properties: USER_REF_PROPERTIES,
    },
  },
}
