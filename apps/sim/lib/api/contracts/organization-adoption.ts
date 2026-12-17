import { z } from 'zod'
import { organizationUsageSummaryQuerySchema } from '@/lib/api/contracts/organization-usage'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

/**
 * Organization adoption (enterprise): which members use which Sim surfaces, read from the daily
 * per-member activity counts. Days are UTC calendar days.
 */

export const ADOPTION_SURFACES = [
  'assistant',
  'agent',
  'search',
  'search_mcp',
  'slack',
  'workflows',
  'api',
] as const
export type AdoptionSurface = (typeof ADOPTION_SURFACES)[number]

/** Total over the surfaces, so a new surface cannot ship without a label in the view and the export. */
export const ADOPTION_SURFACE_LABELS: Record<AdoptionSurface, string> = {
  assistant: 'Assistant',
  agent: 'Agent chats',
  search: 'Search page',
  search_mcp: 'Search MCP',
  slack: 'Slack',
  workflows: 'Workflow runs',
  api: 'Search API',
}

export const ADOPTION_MEMBER_SORTS = ['days', 'uses', 'recent', 'name'] as const
export type AdoptionMemberSort = (typeof ADOPTION_MEMBER_SORTS)[number]

export const ADOPTION_BREAKDOWN_DIMENSIONS = ['department', 'mcp_tool', 'mcp_client'] as const
export type AdoptionBreakdownDimension = (typeof ADOPTION_BREAKDOWN_DIMENSIONS)[number]

export const ADOPTION_PAGE_SIZE = 50
export const ADOPTION_MAX_PAGE = 199

const adoptionWindowQuerySchema = organizationUsageSummaryQuerySchema.omit({ workspaceId: true })

const useCount = z.number().int().nonnegative()
const surfaceCountsSchema = z.object({
  assistant: useCount,
  agent: useCount,
  search: useCount,
  search_mcp: useCount,
  slack: useCount,
  workflows: useCount,
  /** Defaulted so a new client tolerates an old server's response during rollout. */
  api: useCount.default(0),
}) satisfies z.ZodType<Record<AdoptionSurface, number>>

const organizationAdoptionSummarySchema = z.object({
  /** Current members of the organization. */
  members: z.number().int().nonnegative(),
  /** Distinct members active in the 1, 7 and 28 days ending at the window's end (or now). */
  activeMembers: z.object({
    day: z.number().int().nonnegative(),
    week: z.number().int().nonnegative(),
    month: z.number().int().nonnegative(),
  }),
  /** Members active at least once in the window, and the share of members that is. */
  windowActiveMembers: z.number().int().nonnegative(),
  /** The first UTC day with any recorded activity, or null before the first. */
  historyStartsOn: z.string().nullable(),
  coverage: z.number().min(0).max(1).nullable(),
  /** Average daily active members over the window's active members. */
  stickiness: z.number().min(0).max(1).nullable(),
  surfaces: z
    .array(
      z.object({
        surface: z.enum(ADOPTION_SURFACES),
        activeMembers: z.number().int().nonnegative(),
        uses: z.number().int().nonnegative(),
      })
    )
    .max(ADOPTION_SURFACES.length),
  series: z
    .array(z.object({ timestamp: z.string(), activeMembers: z.number().int().nonnegative() }))
    .max(1000),
})
export type OrganizationAdoptionSummary = z.output<typeof organizationAdoptionSummarySchema>

const organizationAdoptionMembersQuerySchema = adoptionWindowQuerySchema.extend({
  sort: z.enum(ADOPTION_MEMBER_SORTS).default('days'),
  page: z.coerce.number().int().min(0).max(ADOPTION_MAX_PAGE).default(0),
})

const organizationAdoptionMemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  image: z.string().optional(),
  department: z.string().nullable(),
  daysActive: z.number().int().nonnegative(),
  uses: surfaceCountsSchema,
  lastActiveAt: z.string().nullable(),
})
export type OrganizationAdoptionMember = z.output<typeof organizationAdoptionMemberSchema>

const organizationAdoptionMembersSchema = z.object({
  rows: z.array(organizationAdoptionMemberSchema).max(ADOPTION_PAGE_SIZE),
  hasMore: z.boolean(),
})
export type OrganizationAdoptionMembers = z.output<typeof organizationAdoptionMembersSchema>

const organizationAdoptionBreakdownQuerySchema = adoptionWindowQuerySchema.extend({
  dimension: z.enum(ADOPTION_BREAKDOWN_DIMENSIONS).default('department'),
})

const organizationAdoptionBreakdownSchema = z.object({
  rows: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        activeMembers: z.number().int().nonnegative(),
        /** Members in a department; calls for a Search MCP tool or client. */
        total: z.number().int().nonnegative(),
        /** Search MCP calls that ended in an error. */
        failed: z.number().int().nonnegative().optional(),
      })
    )
    .max(500),
  /** More groups exist than the 500 returned, largest first. */
  truncated: z.boolean(),
})
export type OrganizationAdoptionBreakdown = z.output<typeof organizationAdoptionBreakdownSchema>

export const getOrganizationAdoptionSummaryContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/usage/adoption/summary',
  params: z.object({ id: organizationIdSchema }),
  query: adoptionWindowQuerySchema,
  response: { mode: 'json', schema: organizationAdoptionSummarySchema },
})

export const listOrganizationAdoptionMembersContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/usage/adoption/members',
  params: z.object({ id: organizationIdSchema }),
  query: organizationAdoptionMembersQuerySchema,
  response: { mode: 'json', schema: organizationAdoptionMembersSchema },
})

export const getOrganizationAdoptionBreakdownContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/usage/adoption/breakdown',
  params: z.object({ id: organizationIdSchema }),
  query: organizationAdoptionBreakdownQuerySchema,
  response: { mode: 'json', schema: organizationAdoptionBreakdownSchema },
})

/** `mode: 'text'`: one CSV row per member over the window. */
export const exportOrganizationAdoptionContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/usage/adoption/export',
  params: z.object({ id: organizationIdSchema }),
  query: adoptionWindowQuerySchema,
  response: { mode: 'text' },
})
