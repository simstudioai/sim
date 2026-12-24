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

export const searchIntegrationStatusSchema = searchIntegrationApprovalSchema.extend({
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
  /** Also disconnects everyone's account for the source. Only for a source being removed. */
  disconnectAccounts: z.boolean().optional(),
})
export type UpdateSearchIntegrationBody = z.input<typeof updateSearchIntegrationBodySchema>
export const updateSearchIntegrationContract = defineRouteContract({
  method: 'PUT',
  path: '/api/knowledge/sim-search/integrations',
  body: updateSearchIntegrationBodySchema,
  response: { mode: 'json', schema: successResponseSchema(searchIntegrationApprovalSchema) },
})
