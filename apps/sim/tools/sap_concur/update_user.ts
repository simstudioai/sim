import type { SapConcurResponse, UpdateUserParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  scimUserOutputProperties,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateUserTool: InternalToolConfig<UpdateUserParams, SapConcurResponse> = {
  id: 'sap_concur_update_user',
  name: 'SAP Concur Update User',
  description: 'Patch a user identity (PATCH /profile/identity/v4.1/Users/{id}).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User UUID to update',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'SCIM PATCH payload. Required: schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"] and Operations, an array of { op, path, value } where op is add, replace, or remove. If the target location is a multi-valued attribute and no filter is specified, the attribute and all values are replaced. Example: deactivate a user with { op: "replace", path: "active", value: false }.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/profile/identity/v4.1/Users/${safeUrlPathSegment(params.userUuid, 'userUuid')}`,
      method: 'PATCH',
      body: params.body,
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Updated SCIM User payload',
      properties: scimUserOutputProperties,
    },
  },
}
