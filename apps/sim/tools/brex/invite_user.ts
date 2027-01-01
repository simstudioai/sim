import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexGetUserResponse, BrexInviteUserParams } from '@/tools/brex/types'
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

const DELIVERY = defineBrexKeyedSite(
  'brex_invite_user',
  'a second invitation would be attempted for the same email, which Brex rejects'
)

export const brexInviteUserTool: ToolConfig<
  BrexInviteUserParams & BrexDeliveryContextParams,
  BrexGetUserResponse
> = {
  id: 'brex_invite_user',
  name: 'Brex Invite User',
  description:
    'Invite a new user to Brex with an optional role, manager, department, location, and title',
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
    firstName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'First name of the user',
    },
    lastName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Last name of the user',
    },
    email: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Email address to send the invitation to',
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
      description: 'Legal entity ID to assign',
    },
    roleName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Role to assign, exactly as the Brex dashboard shows it (Employee, Bookkeeper, Card admin, User management admin, Account admin, AP clerk, or a custom role's name); defaults to Employee",
    },
    metadata: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom key-value string attributes for the user (max 100 entries)',
    },
  },

  request: {
    url: () => `${BREX_API_BASE}/v2/users`,
    method: 'POST',
    headers: (params) => ({
      ...buildBrexHeaders(params.apiKey),
      ...brexIdempotencyHeader(DELIVERY, params),
    }),
    body: (params) => ({
      first_name: params.firstName,
      last_name: params.lastName,
      email: params.email,
      ...buildBrexUserAssignments(params),
    }),
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexUser(data) }
  },

  outputs: BREX_USER_OUTPUTS,
}
