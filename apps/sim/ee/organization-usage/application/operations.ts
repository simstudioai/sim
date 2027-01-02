import type { Principal } from '@sim/auth/principal'
import {
  defineOrganizationOperation,
  type OrganizationOperation,
} from '@/lib/core/application/organization-operation'

export type OrganizationUsagePrincipal = Extract<
  Principal,
  {
    kind:
      | 'session'
      | 'personal_api_key'
      | 'oauth_access_token'
      | 'organization_delegated'
      | 'organization_api_key'
  }
>

export interface OrganizationUsageOperation extends OrganizationOperation {
  readonly authority: 'organization_billing_admin'
  readonly organizationRoles: readonly ['admin', 'owner']
  readonly workspaceApiKey: 'deny'
  readonly principalKinds: readonly OrganizationUsagePrincipal['kind'][]
}

const BASE = {
  authority: 'organization_billing_admin',
  organizationRoles: ['admin', 'owner'],
  minimumRole: 'admin',
  workspaceApiKey: 'deny',
  principalKinds: ['session', 'organization_delegated'],
  delegationAudience: 'sim:settings',
  delegatedServices: ['copilot'],
} as const

/** The reads `/api/v2` publishes, which the organization's own key may make with `usage:read`. */
const PUBLIC_READ = {
  ...BASE,
  principalKinds: [
    'session',
    'personal_api_key',
    'oauth_access_token',
    'organization_delegated',
    'organization_api_key',
  ],
  oauthScope: 'api:read',
  organizationApiKeyScope: 'usage:read',
} as const

/**
 * Every one takes `capability: 'none'`, written out at each call site rather than
 * folded into `BASE`: `check:permission-group-enforcement` reads the literal at
 * the call site, and a capability arriving through a spread is a capability
 * nothing outside the type system ever sees.
 */
export const organizationUsageOperations = {
  /**
   * permission-group-exempt: aggregate organization activity is governed by organization admin authority, not a workspace permission group
   */
  readActivitySummary: defineOrganizationOperation({
    id: 'organization_usage.activity.summary.read',
    contentDelivery: 'none',
    capability: 'none',
    ...BASE,
  }),
  /**
   * permission-group-exempt: organization activity breakdowns require the same organization admin authority as the summary
   */
  readActivityBreakdown: defineOrganizationOperation({
    id: 'organization_usage.activity.breakdown.read',
    contentDelivery: 'none',
    capability: 'none',
    ...BASE,
  }),
  /**
   * permission-group-exempt: organization adoption shows each member's use of Sim surfaces, governed by organization admin authority like the activity it sits beside
   */
  readAdoption: defineOrganizationOperation({
    id: 'organization_usage.adoption.read',
    contentDelivery: 'none',
    capability: 'none',
    ...BASE,
  }),
  /**
   * permission-group-exempt: exports the same per-member adoption under the same organization admin authority
   */
  exportAdoption: defineOrganizationOperation({
    id: 'organization_usage.adoption.export',
    contentDelivery: 'none',
    capability: 'none',
    ...BASE,
  }),
  /**
   * permission-group-exempt: the Insights overview reads the same pooled ledger as the summary, governed by organization billing-admin authority
   */
  readOverview: defineOrganizationOperation({
    id: 'organization_usage.overview.read',
    contentDelivery: 'none',
    capability: 'none',
    ...BASE,
  }),
  /** permission-group-exempt: daily credit history requires organization billing-admin authority. */
  readCalendar: defineOrganizationOperation({
    id: 'organization_usage.calendar.read',
    contentDelivery: 'none',
    capability: 'none',
    ...BASE,
  }),
  /**
   * permission-group-exempt: the organization's pooled ledger is authorized by organization billing-admin authority, which no workspace-shaped group key names
   */
  readSummary: defineOrganizationOperation({
    id: 'organization_usage.summary.read',
    contentDelivery: 'none',
    capability: 'none',
    ...PUBLIC_READ,
  }),
  /**
   * permission-group-exempt: the same pooled ledger, broken down; organization billing-admin authority governs it
   */
  readBreakdown: defineOrganizationOperation({
    id: 'organization_usage.breakdown.read',
    contentDelivery: 'none',
    capability: 'none',
    ...PUBLIC_READ,
  }),
  /**
   * permission-group-exempt: organization billing events, governed by organization billing-admin authority rather than a workspace group
   */
  listEvents: defineOrganizationOperation({
    id: 'organization_usage.events.list',
    contentDelivery: 'none',
    capability: 'none',
    ...PUBLIC_READ,
  }),
  /**
   * permission-group-exempt: counts and cost of the organization's Search requests, governed by organization billing-admin authority like the rest of its usage
   */
  readSearchRequests: defineOrganizationOperation({
    id: 'organization_usage.search_requests.read',
    contentDelivery: 'none',
    capability: 'none',
    ...PUBLIC_READ,
  }),
  /**
   * permission-group-exempt: exports the same organization billing events, governed by organization billing-admin authority like the list
   */
  exportEvents: defineOrganizationOperation({
    id: 'organization_usage.events.export',
    contentDelivery: 'none',
    capability: 'none',
    ...BASE,
  }),
} as const
