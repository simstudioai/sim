import { z } from 'zod'
import {
  createCredentialGroupMcpConnectorBodySchema,
  credentialGroupEnrollmentDetailSchema,
  credentialGroupEnrollmentSchema,
  credentialGroupMcpServerSchema,
  credentialGroupOptionInputSchema,
  credentialGroupProviderSchema,
  credentialGroupSchema,
  inviteCredentialGroupEnrollmentsBodySchema,
  inviteCredentialGroupEnrollmentsContract,
  managedMcpConnectorIdSchema,
  startSlackCredentialGroupConfigurationBodySchema,
  startSlackCredentialGroupConfigurationContract,
  updateCredentialGroupBodySchema,
} from '@/lib/api/contracts/credential-groups'
import { organizationIdSchema, workspaceIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import {
  CONNECTION_REQUEST_PROVIDER_LIMIT,
  connectionRequestPolicySchema,
  storedConnectionRequestPolicySchema,
} from '@/lib/credential-groups/connection-request-policy'
import { ORGANIZATION_CREDENTIAL_TYPES } from '@/lib/credential-groups/credential-types'
import {
  ACCOUNT_SITE_LIMIT,
  ACCOUNT_SITE_NAME_MAX_LENGTH,
  ACCOUNT_SITE_URL_MAX_LENGTH,
  ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT,
  ORGANIZATION_ACCOUNT_WORKSPACE_SEARCH_LIMIT,
  ORGANIZATION_ACCOUNT_WORKSPACE_SEARCH_MAX_LENGTH,
  ORGANIZATION_VIEWER_ACCOUNT_LIMIT,
} from '@/lib/credential-groups/limits'
import {
  organizationAccountWorkspaceGrantsSchema,
  organizationCredentialTypeSchema,
} from '@/lib/credential-groups/workspace-grants'

const organizationAccountsParamsSchema = z.object({ id: organizationIdSchema })
const organizationCredentialGroupSchema = credentialGroupSchema.extend({
  publicId: z.string().min(1).max(128),
  workspaceId: z.null(),
  organizationId: organizationIdSchema,
})
const organizationAccountsResponseSchema = z.object({
  credentialGroup: organizationCredentialGroupSchema,
})

export const getOrganizationAccountsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/connected-accounts',
  params: organizationAccountsParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      credentialGroup: organizationCredentialGroupSchema.nullable(),
      availableProviders: z.array(credentialGroupProviderSchema),
      assistantProviders: z.array(credentialGroupProviderSchema),
      availableMcpConnectors: z.array(managedMcpConnectorIdSchema),
      canManage: z.boolean(),
      indexingAvailable: z.boolean(),
      /**
       * For admins: how many people's connections need a reconnect, keyed by account option id or
       * MCP server id. Integrations with none are absent.
       */
      needsReconnectCounts: z.record(z.string(), z.number().int().nonnegative()).optional(),
      viewerSavedAccounts: z
        .array(
          z.object({
            credentialId: z.string().min(1).max(128),
            displayName: z.string().max(512),
            providerId: z.enum(['jama-service-account', 'flow-service-account']),
            status: z.enum(['active', 'needs_reauth']),
          })
        )
        .max(ORGANIZATION_VIEWER_ACCOUNT_LIMIT)
        .optional(),
      viewerMcpAccounts: z
        .array(
          z.object({
            credentialId: z.string().min(1).max(128),
            displayName: z.string().max(512),
            mcpServerId: z.string().min(1).max(128),
            status: z.enum(['active', 'needs_reauth']),
          })
        )
        .max(ORGANIZATION_VIEWER_ACCOUNT_LIMIT)
        .optional(),
      viewerAccounts: z
        .array(
          z.object({
            credentialId: z.string().min(1).max(128),
            displayName: z.string().max(512),
            providerId: z.string().min(1).max(128),
            groupId: z.string().min(1).max(128),
            optionId: z.string().min(1).max(128),
            status: z.enum(['active', 'needs_reauth']),
            sites: z
              .array(
                z.object({
                  name: z.string().max(ACCOUNT_SITE_NAME_MAX_LENGTH),
                  url: z.string().max(ACCOUNT_SITE_URL_MAX_LENGTH),
                })
              )
              .max(ACCOUNT_SITE_LIMIT),
          })
        )
        .max(ORGANIZATION_VIEWER_ACCOUNT_LIMIT)
        .optional(),
    }),
  },
})
export const ensureOrganizationAccountsBodySchema = z
  .object({ option: credentialGroupOptionInputSchema.optional() })
  .strict()

export const ensureOrganizationAccountsContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/connected-accounts',
  params: organizationAccountsParamsSchema,
  body: ensureOrganizationAccountsBodySchema,
  response: { mode: 'json', schema: organizationAccountsResponseSchema },
})
export const updateOrganizationAccountsContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/organizations/[id]/connected-accounts/[groupId]',
  params: organizationAccountsParamsSchema.extend({ groupId: z.string().min(1).max(128) }),
  body: updateCredentialGroupBodySchema,
  response: { mode: 'json', schema: organizationAccountsResponseSchema },
})
const organizationAccountConnectionResponseSchema = z.object({
  invitationLink: z.string().url(),
  authorizationUrl: z.string().url().max(8192).optional(),
})
export type OrganizationAccountConnectionResponse = z.output<
  typeof organizationAccountConnectionResponseSchema
>

export const startOrganizationAccountConnectionBodySchema = z.union([
  z
    .object({
      optionId: z.string().min(1).max(128),
      oauthCompletionId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      mcpServerId: z.string().min(1).max(128),
      oauthCompletionId: z.string().uuid().optional(),
    })
    .strict(),
])
export type StartOrganizationAccountConnectionBody = z.input<
  typeof startOrganizationAccountConnectionBodySchema
>

export const startOrganizationAccountConnectionContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/connected-accounts/connect',
  params: organizationAccountsParamsSchema,
  body: startOrganizationAccountConnectionBodySchema,
  response: { mode: 'json', schema: organizationAccountConnectionResponseSchema },
})

export const startOrganizationSlackConfigurationContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/connected-accounts/[groupId]/slack-managed-users',
  params: organizationAccountsParamsSchema.extend({ groupId: z.string().min(1).max(128) }),
  /** Omitting `appId` selects the shared Slack app for an organization with no installed bot. */
  body: startSlackCredentialGroupConfigurationBodySchema
    .omit({ slackBotCredentialId: true, clientId: true, clientSecret: true })
    .refine((body) => (body.appId === undefined) === (body.teamId === undefined), {
      message: 'Select the Slack app and its workspace together',
      path: ['appId'],
    }),
  response: startSlackCredentialGroupConfigurationContract.response,
})
export type OrganizationAccountsSettings = z.output<
  typeof getOrganizationAccountsContract.response.schema
>

export type EnsureOrganizationAccountsBody = z.input<
  NonNullable<typeof ensureOrganizationAccountsContract.body>
>
export type UpdateOrganizationAccountsBody = z.input<typeof updateCredentialGroupBodySchema>

const organizationAccountWorkspaceSchema = z.object({
  id: workspaceIdSchema,
  name: z.string().max(256),
})
const organizationAccountWorkspaceAccessSchema = z.object({
  revision: z.number().int().positive(),
  grants: organizationAccountWorkspaceGrantsSchema,
})
export const getOrganizationAccountWorkspaceAccessContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/connected-accounts/workspace-access',
  params: organizationAccountsParamsSchema,
  response: {
    mode: 'json',
    schema: organizationAccountWorkspaceAccessSchema.extend({
      credentialTypes: z
        .array(
          z.object({ id: organizationCredentialTypeSchema, label: z.string().min(1).max(256) })
        )
        .max(ORGANIZATION_CREDENTIAL_TYPES.length),
      /** The granted workspaces that are still active, with their names. */
      workspaces: z
        .array(organizationAccountWorkspaceSchema)
        .max(ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT),
    }),
  },
})
export const searchOrganizationAccountWorkspacesQuerySchema = z
  .object({
    search: z.string().trim().max(ORGANIZATION_ACCOUNT_WORKSPACE_SEARCH_MAX_LENGTH).default(''),
  })
  .strict()
/** Active workspaces without access whose name matches, for adding one on the Access tab. */
export const searchOrganizationAccountWorkspacesContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/connected-accounts/workspace-access/workspaces',
  params: organizationAccountsParamsSchema,
  query: searchOrganizationAccountWorkspacesQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      workspaces: z
        .array(organizationAccountWorkspaceSchema)
        .max(ORGANIZATION_ACCOUNT_WORKSPACE_SEARCH_LIMIT),
    }),
  },
})
export const updateOrganizationAccountWorkspaceAccessBodySchema =
  organizationAccountWorkspaceAccessSchema.strict()

export const updateOrganizationAccountWorkspaceAccessContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/connected-accounts/workspace-access',
  params: organizationAccountsParamsSchema,
  body: updateOrganizationAccountWorkspaceAccessBodySchema,
  response: { mode: 'json', schema: organizationAccountWorkspaceAccessSchema },
})
export type OrganizationAccountWorkspaceAccess = z.output<
  typeof getOrganizationAccountWorkspaceAccessContract.response.schema
>
export type UpdateOrganizationAccountWorkspaceAccessBody = z.input<
  NonNullable<typeof updateOrganizationAccountWorkspaceAccessContract.body>
>

export const getOrganizationConnectionRequestPolicyContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/connected-accounts/workflow-requests',
  params: organizationAccountsParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      /** `0` while no policy was ever saved, which means requests are off. */
      revision: z.number().int().nonnegative(),
      policy: storedConnectionRequestPolicySchema.nullable(),
      /** False when a turned-on policy allows nothing that still exists, so no request can pass. */
      inEffect: z.boolean(),
      workspaces: z
        .array(organizationAccountWorkspaceSchema)
        .max(ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT),
      providers: z
        .array(z.object({ id: z.string().min(1).max(64), label: z.string().max(256) }))
        .max(CONNECTION_REQUEST_PROVIDER_LIMIT),
    }),
  },
})

export const updateOrganizationConnectionRequestPolicyContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/connected-accounts/workflow-requests',
  params: organizationAccountsParamsSchema,
  body: z
    .object({
      /** `0` when no policy was saved yet. */
      revision: z.number().int().nonnegative(),
      policy: connectionRequestPolicySchema,
    })
    .strict(),
  response: {
    mode: 'json',
    schema: z.object({
      revision: z.number().int().positive(),
      policy: storedConnectionRequestPolicySchema,
    }),
  },
})
export type OrganizationConnectionRequestPolicyState = z.output<
  typeof getOrganizationConnectionRequestPolicyContract.response.schema
>
export type UpdateOrganizationConnectionRequestPolicyBody = z.input<
  NonNullable<typeof updateOrganizationConnectionRequestPolicyContract.body>
>

export const listOrganizationAccountPeopleQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(512).optional(),
  email: z.string().trim().max(320).optional(),
  search: z.string().trim().max(320).optional(),
  optionId: z.string().min(1, 'Provider option is required').max(128).optional(),
})

export const listOrganizationAccountPeopleContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/connected-accounts/people',
  params: organizationAccountsParamsSchema,
  query: listOrganizationAccountPeopleQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      enrollments: z.array(credentialGroupEnrollmentDetailSchema).max(100),
      nextCursor: z.string().nullable(),
    }),
  },
})
export const inviteOrganizationAccountPeopleBodySchema =
  inviteCredentialGroupEnrollmentsBodySchema.extend({
    optionId: z.string().min(1, 'Provider option is required').max(128).optional(),
  })

export const inviteOrganizationAccountPeopleContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/connected-accounts/people',
  params: organizationAccountsParamsSchema,
  body: inviteOrganizationAccountPeopleBodySchema,
  response: inviteCredentialGroupEnrollmentsContract.response,
})
const organizationAccountEnrollmentParamsSchema = organizationAccountsParamsSchema.extend({
  enrollmentId: z.string().min(1, 'Enrollment ID is required').max(128),
})
export const resendOrganizationAccountInvitationContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/connected-accounts/people/[enrollmentId]/resend',
  params: organizationAccountEnrollmentParamsSchema,
  query: z.object({
    optionId: z.string().min(1, 'Provider option is required').max(128).optional(),
  }),
  response: {
    mode: 'json',
    schema: z.object({ credentialGroupEnrollment: credentialGroupEnrollmentSchema }),
  },
})
export const revokeOrganizationAccountEnrollmentContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/connected-accounts/people/[enrollmentId]',
  params: organizationAccountEnrollmentParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({ credentialGroupEnrollment: credentialGroupEnrollmentSchema }),
  },
})
export const addOrganizationAccountMcpProviderContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/connected-accounts/mcp-providers',
  params: organizationAccountsParamsSchema,
  body: createCredentialGroupMcpConnectorBodySchema,
  response: { mode: 'json', schema: z.object({ mcpServer: credentialGroupMcpServerSchema }) },
})
export const removeOrganizationAccountMcpProviderContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/connected-accounts/mcp-providers/[connectorId]',
  params: organizationAccountsParamsSchema.extend({ connectorId: managedMcpConnectorIdSchema }),
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})
export type OrganizationAccountPeopleQuery = z.input<
  NonNullable<typeof listOrganizationAccountPeopleContract.query>
>
export type InviteOrganizationAccountPeopleBody = z.input<
  NonNullable<typeof inviteOrganizationAccountPeopleContract.body>
>
export type ResendOrganizationAccountInvitationQuery = z.input<
  NonNullable<typeof resendOrganizationAccountInvitationContract.query>
>
export type AddOrganizationAccountMcpProviderBody = z.input<
  NonNullable<typeof addOrganizationAccountMcpProviderContract.body>
>
export type RemoveOrganizationAccountMcpProviderParams = z.input<
  NonNullable<typeof removeOrganizationAccountMcpProviderContract.params>
>

export const configureOrganizationMcpContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/connected-accounts/databricks',
  params: organizationAccountsParamsSchema,
  body: z
    .object({
      url: z.string().trim().min(1, 'Databricks MCP endpoint is required').max(2048).url(),
      oauthClientId: z.string().trim().min(1, 'OAuth client ID is required').max(2048),
      oauthClientSecret: z.string().min(1).max(8192).nullable().optional(),
      name: z.string().trim().min(1).max(256).optional(),
    })
    .strict(),
  response: { mode: 'json', schema: z.object({ mcpServer: credentialGroupMcpServerSchema }) },
})
export type ConfigureOrganizationMcpBody = z.input<
  NonNullable<typeof configureOrganizationMcpContract.body>
>

export const getOrganizationDatabricksSetupContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/connected-accounts/databricks',
  params: organizationAccountsParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      server: z.object({
        id: z.string().min(1).max(128),
        name: z.string().min(1).max(256),
        url: z.string().max(2048).nullable(),
        oauthClientId: z.string().max(2048).nullable(),
        hasOauthClientSecret: z.boolean(),
        enabled: z.boolean(),
      }),
    }),
  },
})
export type OrganizationDatabricksSetup = z.output<
  typeof getOrganizationDatabricksSetupContract.response.schema
>

export const getOrganizationHexSetupContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/connected-accounts/hex',
  params: organizationAccountsParamsSchema,
  response: { mode: 'json', schema: z.object({ host: z.string().min(1).max(253) }) },
})

export const configureOrganizationHexContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/connected-accounts/hex',
  params: organizationAccountsParamsSchema,
  body: z
    .object({
      /** The Hex workspace address, such as eu.hex.tech or the address copied from the browser. */
      host: z.string().trim().min(1, 'Hex workspace host is required').max(2048),
    })
    .strict(),
  response: { mode: 'json', schema: z.object({ mcpServer: credentialGroupMcpServerSchema }) },
})
export type ConfigureOrganizationHexBody = z.input<
  NonNullable<typeof configureOrganizationHexContract.body>
>

export const getWorkspaceOrganizationAccountsContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/organization-accounts',
  params: z.object({ id: workspaceIdSchema }),
  response: {
    mode: 'json',
    schema: z.object({
      organizationId: organizationIdSchema.nullable(),
      organizationName: z.string().nullable(),
      available: z.boolean(),
      allowed: z.boolean(),
      canManage: z.boolean(),
      providers: z.array(z.object({ id: z.string(), label: z.string() })),
      mcpProviders: z.array(z.object({ id: z.string(), label: z.string() })),
    }),
  },
})

const personalOrganizationAccountSchema = z.object({
  credentialId: z.string().min(1).max(128),
  displayName: z.string(),
  providerId: z.string().min(1),
  /** A source an organization added itself, whose name no catalog holds. */
  providerName: z.string().optional(),
  providerIconUrl: z.string().nullable().optional(),
  kind: z.enum(['oauth', 'mcp']),
  status: z.enum(['active', 'needs_reauth', 'revoked']),
  organizationId: organizationIdSchema,
  organizationName: z.string(),
  enrollmentStatus: z.enum(['invited', 'delivery_failed', 'in_progress', 'completed', 'revoked']),
  canReconnect: z.boolean(),
})
export const listPersonalOrganizationAccountsContract = defineRouteContract({
  method: 'GET',
  path: '/api/users/me/organization-accounts',
  query: z.object({ cursor: z.string().min(1).max(128).optional() }),
  response: {
    mode: 'json',
    schema: z.object({
      accounts: z.array(personalOrganizationAccountSchema).max(50),
      nextCursor: z.string().nullable(),
    }),
  },
})
const reconnectPersonalOrganizationAccountQuerySchema = z.object({
  oauthCompletionId: z.string().uuid().optional(),
})

export const reconnectPersonalOrganizationAccountContract = defineRouteContract({
  method: 'POST',
  path: '/api/users/me/organization-accounts/[credentialId]/reconnect',
  params: z.object({ credentialId: z.string().min(1).max(128) }),
  query: reconnectPersonalOrganizationAccountQuerySchema,
  response: { mode: 'json', schema: organizationAccountConnectionResponseSchema },
})
export const disconnectPersonalOrganizationAccountContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/users/me/organization-accounts/[credentialId]',
  params: z.object({ credentialId: z.string().min(1).max(128) }),
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})
export type PersonalOrganizationAccount = z.output<typeof personalOrganizationAccountSchema>
