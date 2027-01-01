import {
  ORGANIZATION_API_KEY_SCOPES,
  type OrganizationApiKeyScope,
} from '@sim/db/organization-api-key-scopes'
import {
  GENERAL_API_SCOPES,
  generalApiAccess,
  PERSONAL_API_KEY_SCOPES,
} from '@sim/db/personal-api-key-scopes'
import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'

/** One day in milliseconds: a key's expiry options and its creation bounds are counted in days. */
export const DAY_MS = 24 * 60 * 60 * 1000

export const apiKeyAccessSchema = z.enum(['read', 'write'])
export type ApiKeyAccessLevel = z.output<typeof apiKeyAccessSchema>

const personalApiKeyScopeSchema = z.enum(PERSONAL_API_KEY_SCOPES)

/** The scopes chosen for a new key of either kind. */
function scopeListSchema<Scope extends z.ZodType<string>>(scope: Scope) {
  return z
    .array(scope)
    .min(1, 'Choose at least one scope')
    .refine((scopes) => new Set(scopes).size === scopes.length, 'Scopes must be distinct')
}

const apiKeyMetadataSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Defaulted so a new client tolerates an old server's response during rollout. */
  access: apiKeyAccessSchema.default('write'),
  /** What a personal key may do. Null for a key from before scopes existed, and for a workspace key. */
  scopes: z.array(personalApiKeyScopeSchema).nullable().optional(),
  lastUsed: z.string().nullable().optional(),
  createdAt: z.string(),
  expiresAt: z.string().nullable().optional(),
  createdBy: z.string().nullable().optional(),
})

const apiKeyListItemSchema = apiKeyMetadataSchema.extend({
  displayKey: z.string(),
})

const apiKeySchema = apiKeyMetadataSchema.extend({
  key: z.string(),
  displayKey: z.string().optional(),
})

export type ApiKey = z.output<typeof apiKeyListItemSchema>

/**
 * A creation-time expiry, or `null` (and absent) for a key that never expires.
 * The window it must fall in is enforced where the key is created, against the
 * server's clock.
 */
const apiKeyExpiresAtInputSchema = z.iso.datetime({ offset: true }).nullable().optional()

const createApiKeyBodySchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  source: z.enum(['settings', 'deploy_modal']).optional(),
  access: apiKeyAccessSchema.default('write'),
  expiresAt: apiKeyExpiresAtInputSchema,
})

const createPersonalApiKeyBodySchema = createApiKeyBodySchema
  .pick({ name: true, access: true, expiresAt: true })
  .extend({
    /**
     * The General API access, or `none`. Must agree with `scopes`: a server from before scopes ignores
     * them, and rejects `none` rather than creating a full key.
     */
    access: z.enum([...apiKeyAccessSchema.options, 'none']).default('write'),
    /** Omitted, the key holds the General API at `access`, and nothing else. */
    scopes: scopeListSchema(personalApiKeyScopeSchema)
      .refine(
        (scopes) => !GENERAL_API_SCOPES.every((scope) => scopes.includes(scope)),
        'Choose api:read or api:write, not both'
      )
      .optional(),
  })
  .refine(({ access, scopes }) => access !== 'none' || scopes !== undefined, {
    path: ['scopes'],
    message: 'Choose at least one scope',
  })
  .refine(({ access, scopes }) => !scopes || access === (generalApiAccess(scopes) ?? 'none'), {
    path: ['access'],
    message: 'access must match scopes: write with api:write, read with api:read, otherwise none',
  })

const apiKeyIdParamsSchema = z.object({
  id: z.string({ error: 'API key ID is required' }).min(1, 'API key ID is required'),
})

const workspaceApiKeyParamsSchema = z.object({
  id: z.string().min(1),
})

export const workspaceApiKeyIdParamsSchema = z.object({
  id: z.string().min(1),
  keyId: z.string().min(1),
})

export const updateWorkspaceApiKeyBodySchema = z.object({
  name: z.string().min(1, 'Name is required'),
})

const deleteWorkspaceApiKeysBodySchema = z.object({
  keys: z.array(z.string()).min(1),
})

export const listPersonalApiKeysContract = defineRouteContract({
  method: 'GET',
  path: '/api/users/me/api-keys',
  response: {
    mode: 'json',
    schema: z.object({
      keys: z.array(apiKeyListItemSchema),
      /** The scopes the caller may put on a new key. Defaulted for an old server during rollout. */
      availableScopes: z.array(personalApiKeyScopeSchema).default([...GENERAL_API_SCOPES]),
      /**
       * Whether a General API key would work in at least one workspace the caller can reach: one
       * that allows personal keys under a group that does not withhold them. Defaulted for an old
       * server during rollout.
       */
      generalApiUsable: z.boolean().default(true),
    }),
  },
})

export const createPersonalApiKeyContract = defineRouteContract({
  method: 'POST',
  path: '/api/users/me/api-keys',
  body: createPersonalApiKeyBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      key: apiKeySchema,
    }),
  },
})

export const deletePersonalApiKeyContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/users/me/api-keys/[id]',
  params: apiKeyIdParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

export const listWorkspaceApiKeysContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/api-keys',
  params: workspaceApiKeyParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      keys: z.array(apiKeyListItemSchema),
    }),
  },
})

export const createWorkspaceApiKeyContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/api-keys',
  params: workspaceApiKeyParamsSchema,
  body: createApiKeyBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      key: apiKeySchema,
    }),
  },
})

export const deleteWorkspaceApiKeyContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/[id]/api-keys/[keyId]',
  params: workspaceApiKeyIdParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

export const updateWorkspaceApiKeyContract = defineRouteContract({
  method: 'PUT',
  path: '/api/workspaces/[id]/api-keys/[keyId]',
  params: workspaceApiKeyIdParamsSchema,
  body: updateWorkspaceApiKeyBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      key: apiKeyMetadataSchema.extend({
        updatedAt: z.string(),
      }),
    }),
  },
})

export const deleteWorkspaceApiKeysContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/[id]/api-keys',
  params: workspaceApiKeyParamsSchema,
  body: deleteWorkspaceApiKeysBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      deletedCount: z.number(),
    }),
  },
})

const organizationApiKeyScopeSchema = z.enum(ORGANIZATION_API_KEY_SCOPES)

/** The known scopes in a stored value: a retired or malformed one grants nothing. */
export function parseOrganizationApiKeyScopes(value: unknown): OrganizationApiKeyScope[] {
  return Array.isArray(value)
    ? value.filter((scope) => organizationApiKeyScopeSchema.safeParse(scope).success)
    : []
}

const organizationApiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  displayKey: z.string(),
  scopes: z.array(organizationApiKeyScopeSchema),
  lastUsed: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  createdBy: z.string().nullable(),
})

export type OrganizationApiKey = z.output<typeof organizationApiKeySchema>

const organizationApiKeyParamsSchema = z.object({ id: z.string().min(1) })

export const listOrganizationApiKeysContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/api-keys',
  params: organizationApiKeyParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({ keys: z.array(organizationApiKeySchema) }),
  },
})

export const ORGANIZATION_API_KEY_NAME_MAX_LENGTH = 100

export const createOrganizationApiKeyContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/api-keys',
  params: organizationApiKeyParamsSchema,
  body: z.object({
    name: z.string().trim().min(1, 'Name is required').max(ORGANIZATION_API_KEY_NAME_MAX_LENGTH),
    scopes: scopeListSchema(organizationApiKeyScopeSchema),
    expiresAt: apiKeyExpiresAtInputSchema,
  }),
  response: {
    mode: 'json',
    /** `key` appears here and nowhere else; only its hash is stored. */
    schema: z.object({ key: organizationApiKeySchema.extend({ key: z.string() }) }),
  },
})

export const deleteOrganizationApiKeyContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/api-keys/[keyId]',
  params: organizationApiKeyParamsSchema.extend({ keyId: z.string().min(1) }),
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})
