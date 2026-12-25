import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import { successResponseSchema } from '@/lib/api/contracts/knowledge/shared'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { liveSearchPolicySchema } from '@/lib/knowledge/live/policy-schema'

export const searchIntegrationApprovalSchema = z.object({
  connectorType: z.string().min(1, 'connectorType cannot be empty').max(100),
  approved: z.boolean(),
  policy: liveSearchPolicySchema.optional(),
})
export type SearchIntegrationApproval = z.output<typeof searchIntegrationApprovalSchema>

export const searchSourceAudienceSchema = z.enum(['everyone', 'granted'])
export type SearchSourceAudience = z.output<typeof searchSourceAudienceSchema>

export const searchIntegrationStatusSchema = searchIntegrationApprovalSchema.extend({
  /**
   * Set when the source is on for the organization but the viewer needs a grant to use it. Only an
   * administrator, who can still set it up, also sees it as approved.
   */
  withheld: z.boolean().optional(),
  /** Who can use a source that is on: everyone, or only people with a grant. Only administrators see it. */
  audience: searchSourceAudienceSchema.optional(),
  available: z.boolean().optional(),
  configuredServiceSource: z.boolean().optional(),
})
export type SearchIntegrationStatus = z.output<typeof searchIntegrationStatusSchema>

const listSearchIntegrationsQuerySchema = z.object({ organizationId: organizationIdSchema })
export const listSearchIntegrationsContract = defineRouteContract({
  method: 'GET',
  path: '/api/knowledge/sim-search/integrations',
  query: listSearchIntegrationsQuerySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema(z.array(searchIntegrationStatusSchema).max(100)),
  },
})

export const readSearchIntegrationAccountsContract = defineRouteContract({
  method: 'GET',
  path: '/api/knowledge/sim-search/integrations/accounts',
  query: listSearchIntegrationsQuerySchema.extend({
    connectorType: searchIntegrationApprovalSchema.shape.connectorType,
    /** Everyone who connected the source, or only those no grant gives it to. */
    owners: z.enum(['everyone', 'without_grant']).default('everyone'),
  }),
  response: {
    mode: 'json',
    schema: successResponseSchema(
      z.object({
        people: z.number().int().nonnegative(),
        /** Whether this administrator may disconnect other people's accounts. */
        canDisconnect: z.boolean(),
      })
    ),
  },
})

const updateSearchIntegrationBodySchema = searchIntegrationApprovalSchema.extend({
  organizationId: organizationIdSchema,
  /**
   * Also disconnects the accounts of everyone losing the source. Only when removing it, or when
   * changing nothing but its `audience` to `granted`.
   */
  disconnectAccounts: z.boolean().optional(),
  /**
   * Who can use the source: everyone, or only people with a grant. Omitted, it stays as it is.
   * Sent without `policy`, it changes only this, and is refused for a source that is not on.
   */
  audience: searchSourceAudienceSchema.optional(),
})
export type UpdateSearchIntegrationBody = z.input<typeof updateSearchIntegrationBodySchema>
export const updateSearchIntegrationContract = defineRouteContract({
  method: 'PUT',
  path: '/api/knowledge/sim-search/integrations',
  body: updateSearchIntegrationBodySchema,
  response: { mode: 'json', schema: successResponseSchema(searchIntegrationApprovalSchema) },
})
