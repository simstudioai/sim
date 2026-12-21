import {
  documentedSchema,
  RATE_LIMIT_HEADERS,
  RESOURCE_CONFLICT_ERRORS,
  RESOURCE_ERRORS,
  WORKSPACE_API_KEY_DENIED,
} from '@/lib/api/contracts/v2/openapi/shared'
import {
  v2ClearOrganizationWorkspaceBudgetContract,
  v2GetOrganizationDefaultMemberUsageLimitContract,
  v2GetOrganizationMemberUsageLimitContract,
  v2GetOrganizationSearchRequestsContract,
  v2GetOrganizationUsageBreakdownContract,
  v2GetOrganizationUsageSummaryContract,
  v2GetOrganizationWorkspaceBudgetContract,
  v2GetWorkspaceBudgetContract,
  v2ListOrganizationUsageEventsContract,
  v2SetOrganizationWorkspaceBudgetContract,
  v2UpdateOrganizationDefaultMemberUsageLimitContract,
  v2UpdateOrganizationMemberUsageLimitContract,
} from '@/lib/api/contracts/v2/organization-usage'
import { defineOpenApiRoute } from '@/lib/api/openapi/types'
import { memberUsageLimitOperations } from '@/lib/billing/application/member-usage-limits/operations'
import { workspaceBudgetOperations } from '@/lib/billing/application/workspace-budgets/operations'
import { organizationUsageOperations } from '@/ee/organization-usage/application/operations'

/** Settled usage comes from the usage segment cache; see `readUsageDays`. */
const SETTLED_USAGE_CACHED =
  'Usage more than about three hours old can be served from a cache for up to 11 days, so later corrections and deletions can take that long to appear.'

export const organizationUsageOpenApiRoutes = [
  defineOpenApiRoute(
    v2GetOrganizationMemberUsageLimitContract,
    {
      applicationOperation: memberUsageLimitOperations.read,
      operationId: 'getOrganizationMemberUsageLimit',
      summary: 'Get organization member credit limit',
      description: `Read the credit cap that applies to a person, where it comes from, and credits consumed in the organization billing period. Hosted deployments only. The \`userId\` identifies an organization member or external collaborator with workspace access in this organization; it is not a membership record ID. The cap is the person’s own setting, else the organization’s default member credit limit, which never applies to the organization owner; null means no per-person cap, while organization limits still apply. Requires organization Admin access, or an organization API key with \`usage:read\`. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'The person’s current credit cap and billing-period consumption.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetOrganizationMemberUsageLimitContract.params,
        'GetOrganizationMemberUsageLimitParams',
        'Get organization member credit limit parameters',
        'Organization and target user IDs.'
      ),
      query: documentedSchema(
        v2GetOrganizationMemberUsageLimitContract.query,
        'GetOrganizationMemberUsageLimitQuery',
        'Get organization member credit limit query',
        'No query parameters.'
      ),
      response: documentedSchema(
        v2GetOrganizationMemberUsageLimitContract.response.schema,
        'GetOrganizationMemberUsageLimitResponse',
        'Get organization member credit limit response',
        'The person’s current credit cap and billing-period consumption.',
        [
          {
            data: {
              creditsUsed: 200,
              creditLimit: 10000,
              limitSource: 'organization_default',
              memberCreditLimit: null,
              defaultCreditLimit: 10000,
              isOrganizationOwner: false,
              billingInterval: 'month',
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateOrganizationMemberUsageLimitContract,
    {
      applicationOperation: memberUsageLimitOperations.update,
      operationId: 'updateOrganizationMemberUsageLimit',
      summary: 'Update organization member credit limit',
      description: `Set a person’s own credit cap, exempt them from the organization’s default member credit limit, or clear their setting so that default applies. Hosted deployments only. The \`userId\` must identify an organization member or external collaborator with workspace access in this organization. The cap is a nonnegative whole number of credits, not dollars: \`0\` prevents further credit-consuming usage. \`"unlimited"\` removes any per-person cap, whatever the default is or becomes. \`null\` clears the person’s own setting so the default applies, or no per-person cap for the organization owner, whom the default never covers, or when there is no default. A cap on the owner also limits scheduled and other automated runs. Organization limits continue to apply. Retrying the same value is safe. Requires organization Admin access, or an organization API key with \`usage-limits:write\`. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description:
          'The saved credit cap, unlimited, or null when the person has no setting of their own.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2UpdateOrganizationMemberUsageLimitContract.params,
        'UpdateOrganizationMemberUsageLimitParams',
        'Update organization member credit limit parameters',
        'Organization and target user IDs.'
      ),
      query: documentedSchema(
        v2UpdateOrganizationMemberUsageLimitContract.query,
        'UpdateOrganizationMemberUsageLimitQuery',
        'Update organization member credit limit query',
        'No query parameters.'
      ),
      body: documentedSchema(
        v2UpdateOrganizationMemberUsageLimitContract.body,
        'UpdateOrganizationMemberUsageLimitBody',
        'Update organization member credit limit body',
        'Credit cap in whole credits, unlimited for no per-person cap, or null to clear the person’s own setting.',
        [{ creditLimit: 10000 }, { creditLimit: 'unlimited' }, { creditLimit: null }]
      ),
      response: documentedSchema(
        v2UpdateOrganizationMemberUsageLimitContract.response.schema,
        'UpdateOrganizationMemberUsageLimitResponse',
        'Update organization member credit limit response',
        'The saved credit cap, unlimited, or null when the person has no setting of their own.',
        [{ data: { creditLimit: 10000 } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetOrganizationDefaultMemberUsageLimitContract,
    {
      applicationOperation: memberUsageLimitOperations.readDefault,
      operationId: 'getOrganizationDefaultMemberUsageLimit',
      summary: 'Get default member credit limit',
      description: `Read the credit cap that applies to every person in the organization without their own credit limit, except the organization owner, whose account also runs schedules, webhooks and other automated work. Hosted deployments only. Null means no default. Requires organization Admin access, or an organization API key with \`usage:read\`. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'The default member credit limit, or null when none is set.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetOrganizationDefaultMemberUsageLimitContract.params,
        'GetOrganizationDefaultMemberUsageLimitParams',
        'Get default member credit limit parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2GetOrganizationDefaultMemberUsageLimitContract.query,
        'GetOrganizationDefaultMemberUsageLimitQuery',
        'Get default member credit limit query',
        'No query parameters.'
      ),
      response: documentedSchema(
        v2GetOrganizationDefaultMemberUsageLimitContract.response.schema,
        'GetOrganizationDefaultMemberUsageLimitResponse',
        'Get default member credit limit response',
        'The default member credit limit, or null when none is set.',
        [{ data: { creditLimit: 10000 } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateOrganizationDefaultMemberUsageLimitContract,
    {
      applicationOperation: memberUsageLimitOperations.updateDefault,
      operationId: 'updateOrganizationDefaultMemberUsageLimit',
      summary: 'Set default member credit limit',
      description: `Set or remove the credit cap for every person in the organization without their own credit limit, except the organization owner, whose account also runs schedules, webhooks and other automated work. Hosted deployments only. The cap is a nonnegative whole number of credits per billing period, not dollars: \`0\` prevents further credit-consuming usage; \`null\` removes the default. A person’s own credit limit takes precedence. Organization limits continue to apply. Retrying the same value is safe. Requires organization Admin access, or an organization API key with \`usage-limits:write\`. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'The saved default member credit limit, or null when it was removed.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2UpdateOrganizationDefaultMemberUsageLimitContract.params,
        'UpdateOrganizationDefaultMemberUsageLimitParams',
        'Set default member credit limit parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2UpdateOrganizationDefaultMemberUsageLimitContract.query,
        'UpdateOrganizationDefaultMemberUsageLimitQuery',
        'Set default member credit limit query',
        'No query parameters.'
      ),
      body: documentedSchema(
        v2UpdateOrganizationDefaultMemberUsageLimitContract.body,
        'UpdateOrganizationDefaultMemberUsageLimitBody',
        'Set default member credit limit body',
        'Default credit cap in whole credits; null removes it.',
        [{ creditLimit: 10000 }, { creditLimit: null }]
      ),
      response: documentedSchema(
        v2UpdateOrganizationDefaultMemberUsageLimitContract.response.schema,
        'UpdateOrganizationDefaultMemberUsageLimitResponse',
        'Set default member credit limit response',
        'The saved default member credit limit, or null when it was removed.',
        [{ data: { creditLimit: 10000 } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetOrganizationWorkspaceBudgetContract,
    {
      applicationOperation: workspaceBudgetOperations.read,
      operationId: 'getOrganizationWorkspaceBudget',
      summary: 'Get workspace credit budget',
      description: `Read a workspace's monthly credit budget and the credits counted against it this budget month. Hosted deployments only. Runs in a workspace with a budget answer to it instead of member credit limits; organization limits still apply. Usage is counted over the budget month: the organization's monthly billing period, a month-long slice of an annual one, or the calendar month (UTC) without one. Requires organization Admin access, or an organization API key with \`usage:read\`. A workspace outside the organization, or deleted, returns \`404\`. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'The workspace budget, or a null creditLimit when it has none.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetOrganizationWorkspaceBudgetContract.params,
        'GetOrganizationWorkspaceBudgetParams',
        'Get workspace credit budget parameters',
        'Organization and workspace identifiers.'
      ),
      query: documentedSchema(
        v2GetOrganizationWorkspaceBudgetContract.query,
        'GetOrganizationWorkspaceBudgetQuery',
        'Get workspace credit budget query',
        'No query parameters.'
      ),
      response: documentedSchema(
        v2GetOrganizationWorkspaceBudgetContract.response.schema,
        'GetOrganizationWorkspaceBudgetResponse',
        'Get workspace credit budget response',
        'The workspace budget and its usage this budget month.',
        [
          {
            data: {
              creditLimit: 50000,
              creditsUsed: 12400,
              exhausted: false,
              period: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' },
              pendingRequestId: null,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2SetOrganizationWorkspaceBudgetContract,
    {
      applicationOperation: workspaceBudgetOperations.update,
      operationId: 'setOrganizationWorkspaceBudget',
      summary: 'Set workspace credit budget',
      description: `Set a team workspace's monthly credit budget, replacing any it had. Hosted deployments only. The budget is a nonnegative whole number of credits, not dollars: \`0\` prevents further credit-consuming usage in the workspace. Runs in the workspace then answer to the budget instead of member credit limits; organization limits still apply. Usage already counted this budget month stays counted. Member workspaces cannot have a budget and return \`409\`. Retrying the same value is safe. Requires organization Admin access, or an organization API key with \`usage-limits:write\`. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description: 'The saved workspace budget and its usage this budget month.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2SetOrganizationWorkspaceBudgetContract.params,
        'SetOrganizationWorkspaceBudgetParams',
        'Set workspace credit budget parameters',
        'Organization and workspace identifiers.'
      ),
      query: documentedSchema(
        v2SetOrganizationWorkspaceBudgetContract.query,
        'SetOrganizationWorkspaceBudgetQuery',
        'Set workspace credit budget query',
        'No query parameters.'
      ),
      body: documentedSchema(
        v2SetOrganizationWorkspaceBudgetContract.body,
        'SetOrganizationWorkspaceBudgetBody',
        'Set workspace credit budget body',
        'Monthly credit budget in whole credits.',
        [{ creditLimit: 50000 }]
      ),
      response: documentedSchema(
        v2SetOrganizationWorkspaceBudgetContract.response.schema,
        'SetOrganizationWorkspaceBudgetResponse',
        'Set workspace credit budget response',
        'The saved workspace budget and its usage this budget month.',
        [
          {
            data: {
              creditLimit: 50000,
              creditsUsed: 12400,
              exhausted: false,
              period: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' },
              pendingRequestId: null,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ClearOrganizationWorkspaceBudgetContract,
    {
      applicationOperation: workspaceBudgetOperations.update,
      operationId: 'clearOrganizationWorkspaceBudget',
      summary: 'Remove workspace credit budget',
      description: `Remove a workspace's monthly credit budget, so runs there answer to member credit limits again. Hosted deployments only. Organization limits still apply. Retrying is safe: a workspace without a budget is returned unchanged. Requires organization Admin access, or an organization API key with \`usage-limits:write\`. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description:
          'The workspace without a budget, and the credits already counted this budget month.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ClearOrganizationWorkspaceBudgetContract.params,
        'ClearOrganizationWorkspaceBudgetParams',
        'Remove workspace credit budget parameters',
        'Organization and workspace identifiers.'
      ),
      query: documentedSchema(
        v2ClearOrganizationWorkspaceBudgetContract.query,
        'ClearOrganizationWorkspaceBudgetQuery',
        'Remove workspace credit budget query',
        'No query parameters.'
      ),
      response: documentedSchema(
        v2ClearOrganizationWorkspaceBudgetContract.response.schema,
        'ClearOrganizationWorkspaceBudgetResponse',
        'Remove workspace credit budget response',
        'The workspace without a budget.',
        [
          {
            data: {
              creditLimit: null,
              creditsUsed: 12400,
              exhausted: false,
              period: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' },
              pendingRequestId: null,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetWorkspaceBudgetContract,
    {
      applicationOperation: workspaceBudgetOperations.readForWorkspace,
      operationId: 'getWorkspaceBudget',
      summary: 'Get workspace credit budget for members',
      description: `Read the monthly credit budget of a workspace you can access, and the credits counted against it this budget month. Hosted deployments only. A null \`creditLimit\` means the workspace has no budget, so member credit limits apply instead. Usage is counted over the budget month: the organization's monthly billing period, a month-long slice of an annual one, or the calendar month (UTC) without one. Requires workspace Read access, a workspace API key for this workspace, or an organization API key with \`usage:read\` from the organization that owns it.`,
      tags: ['Workspaces'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'The workspace budget, or a null creditLimit when it has none.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetWorkspaceBudgetContract.params,
        'GetWorkspaceBudgetParams',
        'Get workspace credit budget for members parameters',
        'Workspace identifier.'
      ),
      query: documentedSchema(
        v2GetWorkspaceBudgetContract.query,
        'GetWorkspaceBudgetQuery',
        'Get workspace credit budget for members query',
        'No query parameters.'
      ),
      response: documentedSchema(
        v2GetWorkspaceBudgetContract.response.schema,
        'GetWorkspaceBudgetResponse',
        'Get workspace credit budget for members response',
        'The workspace budget and its usage this budget month.',
        [
          {
            data: {
              creditLimit: 50000,
              creditsUsed: 12400,
              exhausted: false,
              period: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' },
              pendingRequestId: null,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetOrganizationUsageSummaryContract,
    {
      applicationOperation: organizationUsageOperations.readSummary,
      operationId: 'getOrganizationUsageSummary',
      summary: 'Get organization usage summary',
      description: `Read pooled credits, a usage series, and an exact previous-period comparison when available. Requires organization Admin access, or an organization API key with \`usage:read\`, and Usage Monitoring: Enterprise when billing is enabled, or deployment enablement when billing is disabled. Defaults to 30 days. Custom dates include both dates in the selected timezone and cannot exceed 92 days. Billing windows exceeding 366 days are rejected. ${SETTLED_USAGE_CACHED} ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Reporting bounds, pooled credits, and chronological usage buckets.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetOrganizationUsageSummaryContract.params,
        'GetOrganizationUsageSummaryParams',
        'Get organization usage summary parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2GetOrganizationUsageSummaryContract.query,
        'GetOrganizationUsageSummaryQuery',
        'Get organization usage summary query',
        'Reporting window and optional workspace filter.'
      ),
      response: documentedSchema(
        v2GetOrganizationUsageSummaryContract.response.schema,
        'GetOrganizationUsageSummaryResponse',
        'Get organization usage summary response',
        'Reporting bounds, pooled credits, and chronological usage buckets.',
        [
          {
            data: {
              window: {
                start: '2026-06-01T00:00:00.000Z',
                end: '2026-07-01T00:00:00.000Z',
                source: 'range',
              },
              bucket: 'day',
              totals: { credits: 200 },
              previousTotals: null,
              series: [{ timestamp: '2026-06-01T00:00:00.000Z', credits: 200, events: 1 }],
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetOrganizationUsageBreakdownContract,
    {
      applicationOperation: organizationUsageOperations.readBreakdown,
      operationId: 'getOrganizationUsageBreakdown',
      summary: 'Get organization usage breakdown',
      description: `Read ranked usage by member, workspace, workflow, model, BYOK provider, or source. Requires organization Admin access, or an organization API key with \`usage:read\`, and Usage Monitoring. \`other\` summarizes groups omitted by the limit. BYOK ranks tokens; other dimensions rank cost. More than 10,000 underlying groups returns \`413\`; narrow the window or workspace. ${SETTLED_USAGE_CACHED} ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: [...RESOURCE_ERRORS, 'PayloadTooLarge'],
      success: {
        description: 'Ranked usage groups and the combined remainder.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetOrganizationUsageBreakdownContract.params,
        'GetOrganizationUsageBreakdownParams',
        'Get organization usage breakdown parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2GetOrganizationUsageBreakdownContract.query,
        'GetOrganizationUsageBreakdownQuery',
        'Get organization usage breakdown query',
        'Reporting window, optional workspace filter, grouping dimension, and result limit.'
      ),
      response: documentedSchema(
        v2GetOrganizationUsageBreakdownContract.response.schema,
        'GetOrganizationUsageBreakdownResponse',
        'Get organization usage breakdown response',
        'Ranked usage groups and the combined remainder.',
        [
          {
            data: {
              dimension: 'member',
              rows: [
                { id: 'user-123', label: 'Example Member', credits: 200, events: 1, share: 1 },
              ],
              other: { credits: 0, events: 0, rowCount: 0, tokens: 0 },
              totalCredits: 200,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetOrganizationSearchRequestsContract,
    {
      applicationOperation: organizationUsageOperations.readSearchRequests,
      operationId: 'getOrganizationSearchRequests',
      summary: 'Get organization Search requests',
      description: `Count Sim Search requests by member, type, surface, or outcome, with the model cost of Assistant answers, which is already charged as credits. Every search, Assistant answer, document read, directory lookup and Sim Link a person or workflow asked for counts once; searches the Assistant runs to write an answer are part of that answer. Failed and cancelled requests are included; API calls rejected before the search starts, such as rate-limited ones, are not. Requires organization Admin access, or an organization API key with \`usage:read\`, and Usage Monitoring. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'Search requests by group, those with the most requests first.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2GetOrganizationSearchRequestsContract.params,
        'GetOrganizationSearchRequestsParams',
        'Get organization Search requests parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2GetOrganizationSearchRequestsContract.query,
        'GetOrganizationSearchRequestsQuery',
        'Get organization Search requests query',
        'Reporting window, grouping, and result limit.'
      ),
      response: documentedSchema(
        v2GetOrganizationSearchRequestsContract.response.schema,
        'GetOrganizationSearchRequestsResponse',
        'Get organization Search requests response',
        'Search requests by group, those with the most requests first.',
        [
          {
            data: {
              groupBy: 'member',
              window: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' },
              rows: [
                {
                  id: 'user-123',
                  label: 'Example Member',
                  requests: 42,
                  succeeded: 40,
                  pending: 0,
                  cost: '1.25',
                },
              ],
              truncated: false,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListOrganizationUsageEventsContract,
    {
      applicationOperation: organizationUsageOperations.listEvents,
      operationId: 'listOrganizationUsageEvents',
      summary: 'List organization usage events',
      description: `List usage events, including zero-cost activity. Requires organization Admin access, or an organization API key with \`usage:read\`, and Usage Monitoring. Defaults to 30 days. Cursors retain the initial reporting window; keep filters and sort unchanged while paging. \`sim-chat\` covers both chat surfaces. Per-event rounding can yield \`credits: 0\` with \`hasCost: true\`. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: {
        description: 'A page of usage events, including zero-cost activity.',
        headers: RATE_LIMIT_HEADERS,
      },
    },
    {
      params: documentedSchema(
        v2ListOrganizationUsageEventsContract.params,
        'ListOrganizationUsageEventsParams',
        'List organization usage events parameters',
        'Organization identifier.'
      ),
      query: documentedSchema(
        v2ListOrganizationUsageEventsContract.query,
        'ListOrganizationUsageEventsQuery',
        'List organization usage events query',
        'Reporting window, source filter, sorting, and pagination.'
      ),
      response: documentedSchema(
        v2ListOrganizationUsageEventsContract.response.schema,
        'ListOrganizationUsageEventsResponse',
        'List organization usage events response',
        'A page of usage events, including zero-cost activity.',
        [
          {
            data: [
              {
                id: 'event-123',
                createdAt: '2026-06-01T09:00:00.000Z',
                source: 'sim-chat',
                description: 'Model usage',
                workflowName: null,
                credits: 200,
                hasCost: true,
              },
            ],
            nextCursor: null,
          },
        ]
      ),
    }
  ),
] as const
