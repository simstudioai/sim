import { z } from 'zod'
import {
  organizationMemberUsageLimitDataSchema,
  updateOrganizationMemberUsageLimitBodySchema,
} from '@/lib/api/contracts/organization'
import {
  MAX_CUSTOM_RANGE_DAYS,
  organizationUsageBreakdownQuerySchema,
  organizationUsageBreakdownResponseSchema,
  organizationUsageSummaryQuerySchema,
  organizationUsageSummaryResponseSchema,
} from '@/lib/api/contracts/organization-usage'
import { noInputSchema, workspaceIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { usageLogSourceSchema } from '@/lib/api/contracts/user'
import {
  v2OrganizationMemberParamsSchema,
  v2OrganizationParamsSchema,
} from '@/lib/api/contracts/v2/organizations'
import {
  v2CursorListResponse,
  v2DataResponse,
  v2PaginationFields,
  v2SortFields,
  v2TimestampSchema,
} from '@/lib/api/contracts/v2/shared'
import {
  defaultMemberCreditLimitUpdateSchema,
  workspaceBudgetUpdateSchema,
} from '@/lib/billing/application/usage-limit-validation'
import { SEARCH_REQUEST_GROUPINGS } from '@/lib/billing/search-requests/types'

const v2OrganizationMemberUsageLimitSchema = organizationMemberUsageLimitDataSchema
  .extend({
    billingInterval: organizationMemberUsageLimitDataSchema.shape.billingInterval.describe(
      'Organization billing interval used for the credit cap.'
    ),
    creditsUsed: z
      .number()
      .describe('Credits used by this person during the organization billing period.'),
    creditLimit: z
      .number()
      .nullable()
      .describe(
        'Credit cap that applies to this person: their own setting, else the organization default, which never applies to the organization owner. Null means no per-person cap; organization limits still apply. Zero prevents further credit-consuming usage.'
      ),
    limitSource: organizationMemberUsageLimitDataSchema.shape.limitSource.describe(
      'Where creditLimit comes from: member for the person’s own setting (with a null creditLimit, they are set to unlimited), organization_default for the default member credit limit, or none when neither applies. The default never applies to the organization owner.'
    ),
    memberCreditLimit: organizationMemberUsageLimitDataSchema.shape.memberCreditLimit.describe(
      'The person’s own credit limit in whole credits, or null when they have none, including when they are set to unlimited (limitSource is member).'
    ),
    defaultCreditLimit: organizationMemberUsageLimitDataSchema.shape.defaultCreditLimit.describe(
      'The organization’s default member credit limit, or null when it sets none.'
    ),
    isOrganizationOwner: organizationMemberUsageLimitDataSchema.shape.isOrganizationOwner.describe(
      'Whether this person owns the organization. The owner’s account also runs schedules, webhooks and other automated work, so the default never applies to it.'
    ),
  })
  .meta({ id: 'V2OrganizationMemberUsageLimit' })

const v2UpdateOrganizationMemberUsageLimitBodySchema = updateOrganizationMemberUsageLimitBodySchema
  .extend({
    creditLimit: updateOrganizationMemberUsageLimitBodySchema.shape.creditLimit.describe(
      'Credit cap for this person in whole credits; 0 prevents further credit-consuming usage. Send unlimited to exempt them from the default member credit limit, or null to clear their own setting, so that default applies unless they own the organization. A cap on the owner also limits scheduled and other automated runs. Organization limits still apply.'
    ),
  })
  .strict()

const v2OrganizationDefaultMemberUsageLimitSchema = z
  .object({
    creditLimit: z
      .number()
      .nullable()
      .describe(
        'Credit cap per billing period for every person without their own credit limit, except the organization owner. Null sets no default.'
      ),
  })
  .meta({ id: 'V2OrganizationDefaultMemberUsageLimit' })

const v2UpdateOrganizationDefaultMemberUsageLimitBodySchema = defaultMemberCreditLimitUpdateSchema
  .extend({
    creditLimit: defaultMemberCreditLimitUpdateSchema.shape.creditLimit.describe(
      'Default credit cap in whole credits for every person without their own credit limit, except the organization owner; 0 prevents their further credit-consuming usage. Send null to remove the default.'
    ),
  })
  .strict()

export const v2GetOrganizationDefaultMemberUsageLimitContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/usage-limits/default',
  params: v2OrganizationParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationDefaultMemberUsageLimitSchema) },
})

export const v2UpdateOrganizationDefaultMemberUsageLimitContract = defineRouteContract({
  method: 'PUT',
  path: '/api/v2/organizations/[organizationId]/usage-limits/default',
  params: v2OrganizationParamsSchema,
  query: noInputSchema,
  body: v2UpdateOrganizationDefaultMemberUsageLimitBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationDefaultMemberUsageLimitSchema) },
})

const v2OrganizationMemberUsageLimitParamsSchema = v2OrganizationMemberParamsSchema.extend({
  userId: v2OrganizationMemberParamsSchema.shape.userId.describe(
    'User ID of an organization member or external collaborator with workspace access in this organization. Use List Organization Members or List Workspace Members to find it.'
  ),
})

export const v2GetOrganizationMemberUsageLimitContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/members/[userId]/usage-limit',
  params: v2OrganizationMemberUsageLimitParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationMemberUsageLimitSchema) },
})

export const v2UpdateOrganizationMemberUsageLimitContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/v2/organizations/[organizationId]/members/[userId]/usage-limit',
  params: v2OrganizationMemberUsageLimitParamsSchema,
  query: noInputSchema,
  body: v2UpdateOrganizationMemberUsageLimitBodySchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      v2UpdateOrganizationMemberUsageLimitBodySchema.meta({
        id: 'V2OrganizationMemberUsageLimitUpdate',
      })
    ),
  },
})

const v2WorkspaceBudgetSchema = z
  .object({
    creditLimit: z
      .number()
      .nullable()
      .describe(
        'Monthly credit budget for the workspace, or null when it has none. Runs in a workspace with a budget answer to it instead of member credit limits; organization limits still apply.'
      ),
    creditsUsed: z
      .number()
      .describe(
        'Credits counted against the workspace’s budget in the current budget month, rounded to whole credits. Usage while the workspace had no budget is not counted.'
      ),
    exhausted: z
      .boolean()
      .describe(
        'Whether the budget is used up, so new runs in the workspace are refused. It compares unrounded usage, so it can differ from comparing the rounded creditsUsed with creditLimit. False without a budget.'
      ),
    period: z
      .object({
        start: v2TimestampSchema.describe('Inclusive start of the current budget month.'),
        end: v2TimestampSchema.describe('Exclusive end of the current budget month.'),
      })
      .describe(
        'The budget month: the organization’s monthly billing period, a month-long slice of a longer billing period, or the calendar month (UTC) without one.'
      ),
    pendingRequestId: z
      .string()
      .nullable()
      .describe(
        "The workspace's pending request for a higher budget, filed by one of its Admins; review it with the organization's access requests. Null when none is pending."
      ),
  })
  .meta({ id: 'V2WorkspaceBudget' })

const v2OrganizationWorkspaceBudgetParamsSchema = v2OrganizationParamsSchema
  .extend({
    workspaceId: workspaceIdSchema.describe(
      'Workspace of this organization. Use List Organization Workspaces to find it.'
    ),
  })
  .strict()

const v2SetOrganizationWorkspaceBudgetBodySchema = workspaceBudgetUpdateSchema
  .extend({
    creditLimit: workspaceBudgetUpdateSchema.shape.creditLimit.describe(
      'Monthly credit budget in whole credits; 0 prevents further credit-consuming usage in the workspace.'
    ),
  })
  .strict()

const organizationWorkspaceBudgetPath =
  '/api/v2/organizations/[organizationId]/workspaces/[workspaceId]/usage-limit'

export const v2GetOrganizationWorkspaceBudgetContract = defineRouteContract({
  method: 'GET',
  path: organizationWorkspaceBudgetPath,
  params: v2OrganizationWorkspaceBudgetParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2WorkspaceBudgetSchema) },
})

export const v2SetOrganizationWorkspaceBudgetContract = defineRouteContract({
  method: 'PUT',
  path: organizationWorkspaceBudgetPath,
  params: v2OrganizationWorkspaceBudgetParamsSchema,
  query: noInputSchema,
  body: v2SetOrganizationWorkspaceBudgetBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2WorkspaceBudgetSchema) },
})

export const v2ClearOrganizationWorkspaceBudgetContract = defineRouteContract({
  method: 'DELETE',
  path: organizationWorkspaceBudgetPath,
  params: v2OrganizationWorkspaceBudgetParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2WorkspaceBudgetSchema) },
})

export const v2GetWorkspaceBudgetContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/workspaces/[workspaceId]/usage-limit',
  params: z
    .object({ workspaceId: workspaceIdSchema.describe('Workspace whose credit budget to read.') })
    .strict(),
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2WorkspaceBudgetSchema) },
})

const windowFields = {
  preset: organizationUsageSummaryQuerySchema.shape.preset
    .default('30d')
    .describe(
      'Reporting window. Custom requires startDate and endDate and is capped at 92 days; other presets reject those bounds. Resolved billing windows are capped at 366 days.'
    ),
  startDate: z.iso
    .date()
    .refine((value) => !value.startsWith('0000'), 'startDate must name a valid calendar year')
    .optional()
    .describe('First calendar date included, in the selected timezone. Requires preset=custom.'),
  endDate: z.iso
    .date()
    .refine((value) => !value.startsWith('0000'), 'endDate must name a valid calendar year')
    .refine(
      (value) => value < '9999-12-31',
      'endDate must be before 9999-12-31 to include the full final day'
    )
    .optional()
    .describe('Last calendar date included, in the selected timezone. Requires preset=custom.'),
}

function validateWindow(
  query: { preset: string; startDate?: string; endDate?: string },
  context: z.RefinementCtx
) {
  if (query.preset !== 'custom') {
    for (const field of ['startDate', 'endDate'] as const) {
      if (query[field] !== undefined)
        context.addIssue({
          code: 'custom',
          path: [field],
          message: `${field} is only accepted with preset=custom`,
        })
    }
    return
  }
  for (const field of ['startDate', 'endDate'] as const) {
    if (query[field] === undefined)
      context.addIssue({
        code: 'custom',
        path: [field],
        message: `${field} is required with preset=custom`,
      })
  }
  if (!query.startDate || !query.endDate) return
  const start = Date.parse(query.startDate)
  const end = Date.parse(query.endDate)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return
  if (end < start)
    context.addIssue({
      code: 'custom',
      path: ['endDate'],
      message: 'endDate must be on or after startDate',
    })
  if ((end - start) / 86_400_000 + 1 > MAX_CUSTOM_RANGE_DAYS)
    context.addIssue({
      code: 'custom',
      path: ['endDate'],
      message: `Custom usage windows cannot exceed ${MAX_CUSTOM_RANGE_DAYS} days`,
    })
}

const v2OrganizationUsageSummaryQuerySchema = organizationUsageSummaryQuerySchema
  .extend(windowFields)
  .strict()
  .superRefine(validateWindow)

const v2OrganizationUsageBreakdownQuerySchema = organizationUsageBreakdownQuerySchema
  .extend({
    ...windowFields,
    limit: v2PaginationFields({
      description: 'Maximum ranked groups to return. Remaining usage is summarized in other.',
    }).limit,
  })
  .strict()
  .superRefine(validateWindow)

const v2OrganizationSearchRequestsQuerySchema = organizationUsageSummaryQuerySchema
  .omit({ workspaceId: true })
  .extend({
    ...windowFields,
    groupBy: z
      .enum(SEARCH_REQUEST_GROUPINGS)
      .default('member')
      .describe('What to count requests by: the person, request type, surface, or outcome.'),
    limit: v2PaginationFields({
      description: 'Maximum groups to return, those with the most requests first.',
    }).limit,
  })
  .strict()
  .superRefine(validateWindow)

const v2SearchRequestCountSchema = z.number().int()

const v2OrganizationSearchRequestsSchema = z
  .object({
    groupBy: z.enum(SEARCH_REQUEST_GROUPINGS).describe('What the rows are grouped by.'),
    window: z
      .object({
        start: v2TimestampSchema.describe('Inclusive reporting-window start.'),
        end: v2TimestampSchema.describe('Exclusive reporting-window end.'),
      })
      .describe('Resolved reporting window. A request counts in the window it began in.'),
    rows: z
      .array(
        z.object({
          id: z
            .string()
            .nullable()
            .describe(
              'The group: a user ID, request type, surface, or outcome. Null for requests no person could be identified for.'
            ),
          label: z.string().describe('The person’s name, or the group itself.'),
          requests: v2SearchRequestCountSchema.describe('Requests made, however they ended.'),
          succeeded: v2SearchRequestCountSchema.describe('Requests that succeeded.'),
          pending: v2SearchRequestCountSchema.describe('Assistant answers still being written.'),
          cost: z
            .string()
            .describe(
              'Recorded model cost of the Assistant answers in US dollars, as a decimal string. It is already charged as credits.'
            ),
        })
      )
      .describe('Groups, those with the most requests first.'),
    truncated: z.boolean().describe('Whether the limit left groups out.'),
  })
  .meta({ id: 'V2OrganizationSearchRequests' })

export const v2GetOrganizationSearchRequestsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/usage/search-requests',
  params: v2OrganizationParamsSchema,
  query: v2OrganizationSearchRequestsQuerySchema,
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationSearchRequestsSchema) },
})

const v2OrganizationUsageEventsQuerySchema = organizationUsageSummaryQuerySchema
  .omit({ workspaceId: true })
  .extend({
    ...windowFields,
    source: usageLogSourceSchema.optional().describe('Restrict events to one product surface.'),
    ...v2PaginationFields({ description: 'Maximum usage events per page.' }),
    ...v2SortFields(['createdAt'] as const, { sortBy: 'createdAt', sortOrder: 'desc' }),
  })
  .strict()
  .superRefine(validateWindow)

const v2OrganizationUsageEventSchema = z
  .object({
    id: z.string().describe('Usage event identifier.'),
    createdAt: v2TimestampSchema.describe('When the usage event was recorded.'),
    source: usageLogSourceSchema.describe('Product surface that recorded the usage.'),
    description: z.string().describe('Usage event description, such as a model name.'),
    workflowName: z
      .string()
      .nullable()
      .describe('Workflow name, or null for non-workflow usage or a deleted workflow.'),
    credits: z.number().describe('Credits consumed by this event, rounded to whole credits.'),
    hasCost: z
      .boolean()
      .describe('Whether the event consumed credits before rounding, including sub-credit usage.'),
  })
  .meta({ id: 'V2OrganizationUsageEvent' })

export const v2GetOrganizationUsageSummaryContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/usage/summary',
  params: v2OrganizationParamsSchema,
  query: v2OrganizationUsageSummaryQuerySchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      organizationUsageSummaryResponseSchema
        .extend({
          window: organizationUsageSummaryResponseSchema.shape.window
            .extend({
              start: v2TimestampSchema.describe('Inclusive reporting-window start.'),
              end: v2TimestampSchema.describe('Exclusive reporting-window end.'),
            })
            .describe('Resolved reporting window.'),
          series: z
            .array(
              organizationUsageSummaryResponseSchema.shape.series.element.extend({
                timestamp: v2TimestampSchema.describe('Start of this calendar bucket.'),
              })
            )
            .describe('Chronological usage buckets, including buckets with no usage.'),
        })
        .meta({ id: 'V2OrganizationUsageSummary' })
    ),
  },
})

export const v2GetOrganizationUsageBreakdownContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/usage/breakdown',
  params: v2OrganizationParamsSchema,
  query: v2OrganizationUsageBreakdownQuerySchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      organizationUsageBreakdownResponseSchema.meta({ id: 'V2OrganizationUsageBreakdown' })
    ),
  },
})

export const v2ListOrganizationUsageEventsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/usage/events',
  params: v2OrganizationParamsSchema,
  query: v2OrganizationUsageEventsQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2OrganizationUsageEventSchema) },
})
