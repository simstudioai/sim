import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexGetUserResponse, BrexUpdateUserParams } from '@/tools/brex/types'
import { BREX_USER_OUTPUTS } from '@/tools/brex/types'
import {
  BREX_API_BASE,
  buildBrexHeaders,
  buildBrexUserAssignments,
  mapBrexUser,
  parseBrexJson,
} from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const DELIVERY = defineBrexKeyedSite(
  'brex_update_user',
  'nothing user-visible — the same user fields are set to the same values'
)

export const brexUpdateUserTool: ToolConfig<
  BrexUpdateUserParams & BrexDeliveryContextParams,
  BrexGetUserResponse
> = {
  id: 'brex_update_user',
  name: 'Brex Update User',
  description:
    "Update a Brex user's status (suspend, reactivate, archive, or delete), role, manager, department, location, title, or cost center",
  version: '1.0.0',
  effect: 'write',
  oauth: BREX_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Brex user token (generated from Developer Settings in the Brex dashboard)',
    },
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the user to update',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'New status: ACTIVE or DISABLED (suspend/unsuspend an active user), INACTIVE or ARCHIVED (archive/restore an inactive user), or DELETED (withdraw an invitation or delete an inactive user)',
    },
    managerId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "User ID of the user's manager",
    },
    departmentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Department ID to assign',
    },
    locationId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Location ID to assign',
    },
    titleId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Title ID to assign',
    },
    costCenterId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cost center ID to assign',
    },
    legalEntityId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Legal entity ID the user reports into',
    },
    roleName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "New role, exactly as the Brex dashboard shows it (Employee, Bookkeeper, Card admin, User management admin, Account admin, AP clerk, or a custom role's name); card access is unchanged",
    },
    metadata: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom key-value string attributes for the user (max 100 entries)',
    },
  },

  request: {
    url: (params) => `${BREX_API_BASE}/v2/users/${safeUrlPathSegment(params.userId, 'userId')}`,
    method: 'PUT',
    headers: (params) => ({
      ...buildBrexHeaders(params.apiKey),
      ...brexIdempotencyHeader(DELIVERY, params),
    }),
    body: (params) => {
      const body: Record<string, unknown> = { ...buildBrexUserAssignments(params) }
      if (params.status) body.status = params.status
      if (Object.keys(body).length === 0) {
        throw new Error('Provide at least one field to update the user')
      }
      return body
    },
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexUser(data) }
  },

  outputs: BREX_USER_OUTPUTS,
}
