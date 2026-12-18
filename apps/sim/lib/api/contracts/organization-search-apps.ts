import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

/** The most apps one listing returns; the rest are reported as truncated. */
export const ORGANIZATION_SEARCH_APPS_MAX = 200

const organizationParamsSchema = z.object({ id: organizationIdSchema })

const organizationSearchAppSchema = z.object({
  clientId: z.string(),
  /** Self-reported by the app when it registered, so not proof of who made it. */
  name: z.string().nullable(),
  onDevice: z.boolean(),
  /** The web origins and app links the app receives its sign-in code at. */
  destinations: z.array(z.string()),
  /** Members who used it with Sim Search in the window. */
  activeMembers: z.number().int().min(0),
  /** Members who still hold a grant, which revoking ends. */
  connectedMembers: z.number().int().min(0),
  lastUsedAt: z.string().nullable(),
})

export type OrganizationSearchApp = z.output<typeof organizationSearchAppSchema>

const organizationSearchAppsSchema = z.object({
  apps: z.array(organizationSearchAppSchema).max(ORGANIZATION_SEARCH_APPS_MAX),
  truncated: z.boolean(),
})

export const listOrganizationSearchAppsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/search/apps',
  params: organizationParamsSchema,
  response: { mode: 'json', schema: organizationSearchAppsSchema },
})

export const revokeOrganizationSearchAppContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/search/apps/[clientId]/revoke',
  params: organizationParamsSchema.extend({
    clientId: z.string().min(1, 'Client ID is required').max(200),
  }),
  response: {
    mode: 'json',
    schema: z.object({ revokedMembers: z.number().int().min(1) }),
  },
})
