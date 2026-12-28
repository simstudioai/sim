import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import { successResponseSchema } from '@/lib/api/contracts/knowledge/shared'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { searchConnectionTargetSchema } from '@/lib/knowledge/search/connection-target'

/** Set for a source the organization added, which no catalog describes. */
const customSourceIconUrlSchema = z.string().nullable().optional()

const personalSearchIntegrationSchema = z.object({
  name: z.string().max(200),
  providerId: z.string().min(1).max(100),
  connectorType: z.string().min(1).max(100),
  description: z.string().max(240),
  iconUrl: customSourceIconUrlSchema,
  accounts: z
    .array(
      z.object({
        credentialId: z.string().min(1).max(128),
        displayName: z.string(),
        status: z.enum(['connected', 'reconnect_needed']),
        action: searchConnectionTargetSchema.nullable(),
      })
    )
    .max(100),
  connectionStatus: z.enum(['connected', 'reconnect_needed', 'not_connected', 'unavailable']),
  action: searchConnectionTargetSchema.nullable(),
})

export const personalSearchIntegrationPageSchema = z.object({
  completedCredentialId: z.string().min(1).max(128).nullable(),
  connections: z.array(personalSearchIntegrationSchema).max(150),
  available: z
    .array(
      z.object({
        name: z.string().max(200),
        description: z.string().max(240),
        iconUrl: customSourceIconUrlSchema,
        target: searchConnectionTargetSchema,
      })
    )
    .max(300),
  nextCursor: z.string().max(1024).nullable(),
})

const personalSearchIntegrationsQuerySchema = z.object({
  completionId: z.string().uuid().optional(),
  organizationId: organizationIdSchema,
  connectorType: z.string().trim().min(1).max(100).optional(),
})
export type PersonalSearchIntegrationsQuery = z.input<typeof personalSearchIntegrationsQuerySchema>

export const listPersonalSearchIntegrationsContract = defineRouteContract({
  method: 'GET',
  path: '/api/knowledge/sim-search/personal-integrations',
  query: personalSearchIntegrationsQuerySchema,
  response: { mode: 'json', schema: successResponseSchema(personalSearchIntegrationPageSchema) },
})

export const connectPersonalSearchIntegrationBodySchema = z.object({
  organizationId: organizationIdSchema,
  target: searchConnectionTargetSchema,
  oauthCompletionId: z.string().uuid(),
})
export type ConnectPersonalSearchIntegrationBody = z.input<
  typeof connectPersonalSearchIntegrationBodySchema
>
export const connectPersonalSearchIntegrationContract = defineRouteContract({
  method: 'POST',
  path: '/api/knowledge/sim-search/personal-integrations',
  body: connectPersonalSearchIntegrationBodySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema(
      z.object({
        url: z.string().url(),
      })
    ),
  },
})
