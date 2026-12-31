import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type { BambooHRListUsersParams, BambooHRListUsersResponse } from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRIdOrNull,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListUsersTool: ToolConfig<BambooHRListUsersParams, BambooHRListUsersResponse> =
  {
    id: 'bamboohr_list_users',
    name: 'BambooHR List Users',
    description:
      'List the people who can sign in to BambooHR. An email may be a home email when there is no work one.',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
    oauth: BAMBOOHR_OAUTH,

    params: {
      ...BAMBOOHR_AUTH_PARAMS,
      userStatus: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only users with this status: enabled or disabled. Defaults to both',
      },
    },

    request: {
      url: (params) =>
        bambooHRUrl(params, '/api/v1/meta/users', { status: params.userStatus?.trim() }),
      method: 'GET',
      headers: bambooHRHeaders,
      retry: BAMBOOHR_READ_RETRY,
    },

    transformResponse: async (response) => ({
      success: true,
      output: {
        users: Object.values(toRecord(await response.json()))
          .map(toRecord)
          .map((user) => ({
            id: bambooHRIdOrNull(user.id),
            employeeId: user.employeeId === 0 ? null : bambooHRIdOrNull(user.employeeId),
            firstName: toStringOrNull(user.firstName),
            lastName: toStringOrNull(user.lastName),
            email: toStringOrNull(user.email),
            status: toStringOrNull(user.status),
            lastLogin: toStringOrNull(user.lastLogin),
          })),
      },
    }),

    outputs: {
      users: {
        type: 'array',
        description: 'BambooHR users',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'User ID', nullable: true },
            employeeId: {
              type: 'string',
              description: 'Internal ID of their employee record',
              nullable: true,
            },
            firstName: { type: 'string', description: 'First name', nullable: true },
            lastName: { type: 'string', description: 'Last name', nullable: true },
            email: { type: 'string', description: 'Email address', nullable: true },
            status: { type: 'string', description: 'enabled or disabled', nullable: true },
            lastLogin: { type: 'string', description: 'Last sign-in', nullable: true },
          },
        },
      },
    },
  }
