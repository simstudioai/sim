import { z } from 'zod'
import { scalewayProjectBaseUrl } from '@/lib/api-key/scaleway-project'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { type ContractJsonResponse, defineRouteContract } from '@/lib/api/contracts/types'

export const byokProviderIdSchema = z.enum([
  'openai',
  'anthropic',
  'google',
  'mistral',
  'zai',
  'kimi',
  'typesafe',
  'xai',
  'fireworks',
  'together',
  'baseten',
  'nebius',
  'ollama-cloud',
  'kie',
  'vercel-ai-gateway',
  'scaleway',
  'litellm',
  'thinkingmachines',
  'minimax',
  'alibaba',
  'falai',
  'firecrawl',
  'exa',
  'context_dev',
  'tinyfish',
  'serper',
  'linkup',
  'perplexity',
  'jina',
  'google_cloud',
  'parallel_ai',
  'brandfetch',
  'cohere',
  'hunter',
  'peopledatalabs',
  'findymail',
  'prospeo',
  'wiza',
  'zerobounce',
  'neverbounce',
  'millionverifier',
  'datagma',
  'dropcontact',
  'leadmagic',
  'icypeas',
  'enrow',
])

export type BYOKProviderId = z.output<typeof byokProviderIdSchema>

/** Maximum number of BYOK keys a single workspace or organization may store per provider. */
const MAX_BYOK_KEYS_PER_PROVIDER = 10

/**
 * Providers whose stored entry is an OpenAI-compatible server the workspace runs: each entry
 * carries a base URL and an optional key. Every other provider stores a key and no URL.
 */
const BYOK_ENDPOINT_PROVIDER_IDS = ['litellm'] as const satisfies readonly BYOKProviderId[]

export function isByokEndpointProvider(providerId: string): boolean {
  return (BYOK_ENDPOINT_PROVIDER_IDS as readonly string[]).includes(providerId)
}

/** The base URL stored with an entry: an endpoint provider's server, or a Scaleway Project's URL. */
export function byokBaseUrlToStore(entry: {
  providerId: BYOKProviderId
  baseUrl?: string
  projectId?: string
}): string | null {
  if (isByokEndpointProvider(entry.providerId)) return entry.baseUrl ?? null
  if (entry.providerId === 'scaleway' && entry.projectId) {
    return scalewayProjectBaseUrl(entry.projectId)
  }
  return null
}

/**
 * How many entries a workspace or organization may store for a provider. An endpoint provider
 * keeps one: its entries name different servers, so rotating across them would run a model on a
 * server that may not serve it.
 */
export function maxByokKeysForProvider(providerId: string): number {
  return isByokEndpointProvider(providerId) ? 1 : MAX_BYOK_KEYS_PER_PROVIDER
}

/** The refusal for an entry past {@link maxByokKeysForProvider}. */
export function byokKeyLimitMessage(
  owner: 'workspace' | 'organization',
  providerId: string
): string {
  const subject = owner === 'workspace' ? 'A workspace' : 'An organization'
  return isByokEndpointProvider(providerId)
    ? `${subject} can store one endpoint for this provider. Update it instead.`
    : `${subject} can store at most ${MAX_BYOK_KEYS_PER_PROVIDER} keys per provider`
}

const byokKeySchema = z.object({
  id: z.string(),
  providerId: byokProviderIdSchema,
  name: z.string().nullable(),
  maskedKey: z.string(),
  baseUrl: z.string().nullable(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

const byokKeyMutationSchema = z.object({
  id: z.string(),
  providerId: byokProviderIdSchema,
  name: z.string().nullable(),
  maskedKey: z.string(),
  baseUrl: z.string().nullable(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})

export const byokWorkspaceParamsSchema = z.object({
  id: z.string().min(1),
})

const byokOrganizationParamsSchema = z.object({
  id: organizationIdSchema,
})

/**
 * Why an endpoint's base URL can't be saved, or null. The URL is stored in plaintext and listed to
 * everyone who can read the BYOK keys, so it must not carry a secret: credentials and a query are refused (the
 * server's key goes in the API key field, which is encrypted and masked), and so is a fragment,
 * which an OpenAI-compatible base URL can't hold either.
 */
function byokEndpointUrlProblem(baseUrl: string): string | null {
  // An unparseable URL is already reported by the field's own `.url()` check.
  if (!URL.canParse(baseUrl)) return null
  const url = new URL(baseUrl)
  if (url.username || url.password || url.search || url.hash) {
    return 'Base URL must not include credentials, a query or a fragment. Put the key in the API key field.'
  }
  return null
}

export const byokProjectIdSchema = z.string().trim().uuid('Project ID must be a UUID')

const upsertByokKeyBodySchema = z
  .object({
    providerId: byokProviderIdSchema,
    /** Required for every provider except an endpoint provider, whose server may need no key. */
    apiKey: z.string().min(1, 'API key is required').optional(),
    /** The server's root or `/v1` URL; required for an endpoint provider, refused for any other. */
    baseUrl: z
      .string()
      .trim()
      .url('Base URL must be a valid URL')
      .max(2048, 'Base URL must be 2048 characters or fewer')
      .optional(),
    /** Scaleway only: the Project the key's requests are scoped to; the default Project when absent. */
    projectId: byokProjectIdSchema.optional(),
    /** When set, updates that specific key; otherwise a new key is added for the provider. */
    keyId: z.string().min(1, 'keyId cannot be empty').optional(),
    /** Display label for the key. An empty string clears the label. */
    name: z.string().trim().max(120, 'Name must be 120 characters or fewer').optional(),
  })
  .superRefine((body, ctx) => {
    if (body.projectId !== undefined && body.providerId !== 'scaleway') {
      ctx.addIssue({
        code: 'custom',
        path: ['projectId'],
        message: 'This provider does not take a Project ID',
      })
    }
    if (isByokEndpointProvider(body.providerId)) {
      const problem = body.baseUrl ? byokEndpointUrlProblem(body.baseUrl) : 'Base URL is required'
      if (problem) ctx.addIssue({ code: 'custom', path: ['baseUrl'], message: problem })
      return
    }
    if (body.baseUrl !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseUrl'],
        message: 'This provider does not take a base URL',
      })
    }
    if (!body.apiKey) {
      ctx.addIssue({ code: 'custom', path: ['apiKey'], message: 'API key is required' })
    }
  })

export const deleteByokKeyBodySchema = z.object({
  providerId: byokProviderIdSchema,
  /** When set, deletes only that key; otherwise every key for the provider is removed. */
  keyId: z.string().min(1, 'keyId cannot be empty').optional(),
})

export const listByokKeysContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/byok-keys',
  params: byokWorkspaceParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      keys: z.array(byokKeySchema),
    }),
  },
})

export const upsertByokKeyContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/byok-keys',
  params: byokWorkspaceParamsSchema,
  body: upsertByokKeyBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      key: byokKeyMutationSchema,
    }),
  },
})

export const deleteByokKeyContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/[id]/byok-keys',
  params: byokWorkspaceParamsSchema,
  body: deleteByokKeyBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

export const listOrganizationByokKeysContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/byok-keys',
  params: byokOrganizationParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      keys: z.array(byokKeySchema),
      entitled: z.boolean(),
    }),
  },
})

export const upsertOrganizationByokKeyContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/byok-keys',
  params: byokOrganizationParamsSchema,
  body: upsertByokKeyBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      key: byokKeyMutationSchema,
    }),
  },
})

export const deleteOrganizationByokKeyContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/byok-keys',
  params: byokOrganizationParamsSchema,
  body: deleteByokKeyBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

export const getInheritedByokStatusContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/byok-keys/inherited-status',
  params: byokWorkspaceParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      inheritedProviderIds: z.array(byokProviderIdSchema).max(byokProviderIdSchema.options.length),
    }),
  },
})

export type BYOKKeysResponse = ContractJsonResponse<typeof listByokKeysContract>
export type OrganizationBYOKKeysResponse = ContractJsonResponse<
  typeof listOrganizationByokKeysContract
>
export type InheritedBYOKStatusResponse = ContractJsonResponse<
  typeof getInheritedByokStatusContract
>
