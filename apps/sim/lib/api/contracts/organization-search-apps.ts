import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

/**
 * The most OAuth clients one listing reads for an organization. Each install
 * of a command-line app registers its own client, so this bounds installs, not
 * apps; past it the most recently used are kept and the listing says so.
 */
export const ORGANIZATION_SEARCH_APP_CLIENTS_MAX = 2000

const organizationParamsSchema = z.object({ id: organizationIdSchema })

const organizationSearchAppSchema = z.object({
  /** What the allow list calls the app: an app id, an HTTPS origin, or a registered name. */
  key: z.string(),
  label: z.string(),
  /** The names its clients registered, which they chose themselves. */
  names: z.array(z.string()),
  /** Members who used it with Sim Search in the window. */
  activeMembers: z.number().int().min(0),
  /** Members who still hold a grant, which revoking ends. */
  connectedMembers: z.number().int().min(0),
  lastUsedAt: z.string().nullable(),
})

export type OrganizationSearchApp = z.output<typeof organizationSearchAppSchema>

const organizationSearchAppsSchema = z.object({
  apps: z.array(organizationSearchAppSchema).max(ORGANIZATION_SEARCH_APP_CLIENTS_MAX),
  /** Whether the organization had more clients than one listing reads. */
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
  path: '/api/organizations/[id]/search/apps/revoke',
  params: organizationParamsSchema,
  body: z.object({ key: z.string().min(1, 'App is required').max(500) }),
  response: {
    mode: 'json',
    schema: z.object({
      revokedMembers: z.number().int().min(1),
      revokedClients: z.number().int().min(1),
    }),
  },
})
