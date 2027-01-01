import type { CreateUserParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  scimUserOutputProperties,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const createUserTool: InternalToolConfig<CreateUserParams, SapConcurResponse> = {
  id: 'sap_concur_create_user',
  name: 'SAP Concur Create User',
  description: 'Create a new user identity (POST /profile/identity/v4.1/Users).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'SCIM User payload. Required: schemas (["urn:ietf:params:scim:schemas:core:2.0:User"]), userName, active, name.familyName, name.givenName, emails[].value, and companyId, which is required and immutable and must be set inside the "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User" block, not at the top level. Optional: externalId, displayName, nickName, title, timezone, preferredLanguage, phoneNumbers, addresses, entitlements (Expense, Invoice, Request, Travel), and other enterprise fields such as employeeNumber, costCenter, department, and manager.value.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/profile/identity/v4.1/Users`,
      method: 'POST',
      body: params.body,
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Created SCIM User payload',
      properties: scimUserOutputProperties,
    },
  },
}
