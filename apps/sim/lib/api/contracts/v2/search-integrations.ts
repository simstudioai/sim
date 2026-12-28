import { z } from 'zod'
import { noInputSchema, organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { v2CursorListResponse, v2DataResponse } from '@/lib/api/contracts/v2/shared'

const collectionPath = '/api/v2/organizations/[organizationId]/search/integrations'
const organizationParams = z.strictObject({
  organizationId: organizationIdSchema.describe('Organization identifier.'),
})

const connectorTypeSchema = z
  .string()
  .min(1, 'connectorType cannot be empty')
  .max(100)
  .describe('Integration identifier, such as `slack`.')
const enabledSchema = z.boolean().describe('Whether people can search the integration.')
const accessModeSchema = z
  .enum(['member', 'service_account'])
  .describe(
    'Whether each person searches with their own account, or everyone through a service account.'
  )
const sourceIdSchema = z.string().trim().min(1).max(100)

export const v2ListSearchIntegrationsContract = defineRouteContract({
  method: 'GET',
  path: collectionPath,
  params: organizationParams,
  query: noInputSchema,
  response: {
    mode: 'json',
    schema: v2CursorListResponse(
      z.object({
        connectorType: connectorTypeSchema,
        enabled: enabledSchema,
        accessMode: accessModeSchema
          .nullable()
          .describe(
            'Whether each person searches with their own account, or everyone through a service account. The default when nothing is saved.'
          ),
        sourceId: z
          .string()
          .nullable()
          .describe('Search source whose service account is used, or null.'),
        available: z.boolean().describe('Whether this deployment can offer the integration.'),
        serviceAccountReady: z
          .boolean()
          .describe('Whether the service account it searches through is connected.'),
      }),
      { paged: false }
    ),
  },
})

export const v2UpdateSearchIntegrationContract = defineRouteContract({
  method: 'PATCH',
  path: `${collectionPath}/[connectorType]`,
  params: organizationParams.extend({ connectorType: connectorTypeSchema }),
  query: noInputSchema,
  body: z
    .strictObject({
      enabled: enabledSchema,
      accessMode: accessModeSchema
        .optional()
        .describe('How people search the integration. Omit to keep the saved choice.'),
      sourceId: sourceIdSchema
        .optional()
        .describe(
          'Search source whose service account to use. Required with `accessMode` service_account, except for `github` and `gitlab`, which choose their own.'
        ),
    })
    .refine(
      ({ accessMode, sourceId }) => sourceId === undefined || accessMode === 'service_account',
      { path: ['sourceId'], message: 'sourceId needs accessMode service_account' }
    ),
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({ connectorType: connectorTypeSchema, enabled: enabledSchema })
    ),
  },
})
