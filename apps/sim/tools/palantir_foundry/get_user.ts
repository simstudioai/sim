import { toStringOrNull } from '@sim/utils/coerce'
import type { FoundryGetUserParams, FoundryGetUserResponse } from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  readRecord,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryGetUserTool: ToolConfig<FoundryGetUserParams, FoundryGetUserResponse> =
  {
    id: 'palantir_foundry_get_user',
    name: 'Palantir Foundry Get User',
    description: 'Look up the Foundry user behind a user ID, such as the author of an edit.',
    version: '1.0.0',
    effect: 'read',
    oauth: foundryOAuth,
    errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
    params: {
      ...foundryAuthParams,
      userId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'User ID, e.g. from List Object Edits',
      },
    },
    request: {
      ...foundryGet,
      url: (params) =>
        foundryUrl(params.instanceUrl, `/admin/users/${segment(params.userId, 'userId')}`),
    },
    transformResponse: async (response) => {
      const row = await readRecord(response)
      return {
        success: true,
        output: {
          user: {
            id: toStringOrNull(row.id),
            username: toStringOrNull(row.username),
            givenName: toStringOrNull(row.givenName),
            familyName: toStringOrNull(row.familyName),
            email: toStringOrNull(row.email),
            status: toStringOrNull(row.status),
          },
        },
      }
    },
    outputs: {
      user: {
        type: 'object',
        description: 'Foundry user',
        properties: {
          id: { type: 'string', description: 'User ID', nullable: true },
          username: { type: 'string', description: 'Username', nullable: true },
          givenName: { type: 'string', description: 'Given name', nullable: true },
          familyName: { type: 'string', description: 'Family name', nullable: true },
          email: { type: 'string', description: 'Email address', nullable: true },
          status: { type: 'string', description: 'ACTIVE or DELETED', nullable: true },
        },
      },
    },
  }
