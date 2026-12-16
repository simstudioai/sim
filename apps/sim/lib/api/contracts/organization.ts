import { z } from 'zod'
import {
  organizationIdSchema,
  organizationRoleSchema,
  piiRedactionSettingsSchema,
  retentionOverridesSchema,
} from '@/lib/api/contracts/primitives'
import { organizationBillingDataSchema } from '@/lib/api/contracts/subscription'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { deploymentShapeSchema } from '@/lib/api/contracts/workspaces'
import {
  defaultMemberCreditLimitUpdateSchema,
  memberCreditLimitUpdateSchema,
} from '@/lib/billing/application/usage-limit-validation'
import {
  organizationRosterSchema as domainOrganizationRosterSchema,
  rosterMemberSchema as domainRosterMemberSchema,
  rosterPendingInvitationSchema as domainRosterPendingInvitationSchema,
  rosterWorkspaceAccessSchema as domainRosterWorkspaceAccessSchema,
} from '@/lib/organizations/application/member-roster-schema'
import { addOrganizationDomainBodySchema } from '@/lib/organizations/domain-validation'

const numericResponseSchema = z.preprocess((value) => {
  if (typeof value !== 'string') return value
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : value
}, z.number())

const organizationParamsSchema = z.object({
  id: z.string().min(1),
})

const organizationMemberParamsSchema = z.object({
  id: z.string().min(1),
  memberId: z.string().min(1),
})

const organizationMemberQuerySchema = z
  .object({
    include: z.enum(['usage']).optional(),
    /** Members whose name or email contains this. */
    search: z.string().trim().max(200, 'search cannot exceed 200 characters').optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .passthrough()

export const updateOrganizationBodySchema = z.object({
  name: z.string().trim().min(1, 'Organization name is required').optional(),
  slug: z
    .string()
    .trim()
    .min(1, 'Organization slug is required')
    .regex(
      /^[a-z0-9-_]+$/,
      'Slug can only contain lowercase letters, numbers, hyphens, and underscores'
    )
    .optional(),
  logo: z.string().nullable().optional(),
})

export const updateOrganizationMemberRoleBodySchema = z.object({
  role: organizationRoleSchema,
})

const organizationDataRetentionHoursSchema = z
  .number()
  .int()
  .min(24)
  .max(43800)
  .nullable()
  .optional()

export const updateOrganizationDataRetentionBodySchema = z.object({
  logRetentionHours: organizationDataRetentionHoursSchema,
  softDeleteRetentionHours: organizationDataRetentionHoursSchema,
  taskCleanupHours: organizationDataRetentionHoursSchema,
  fileVersionRetentionHours: organizationDataRetentionHoursSchema,
  meetingTranscriptRetentionHours: organizationDataRetentionHoursSchema,
  deletedMeetingRetentionHours: organizationDataRetentionHoursSchema,
  piiRedaction: piiRedactionSettingsSchema.optional(),
  retentionOverrides: retentionOverridesSchema.optional(),
})

export type UpdateOrganizationDataRetentionBody = z.input<
  typeof updateOrganizationDataRetentionBodySchema
>

const organizationRetentionValuesSchema = z.object({
  logRetentionHours: z.number().int().nullable(),
  softDeleteRetentionHours: z.number().int().nullable(),
  taskCleanupHours: z.number().int().nullable(),
  fileVersionRetentionHours: z.number().int().nullable(),
  /** Null keeps transcripts. Absent where the organization does not have meeting notes. */
  meetingTranscriptRetentionHours: z.number().int().nullable().optional(),
  /** Null keeps deleted meetings. Absent as above. */
  deletedMeetingRetentionHours: z.number().int().nullable().optional(),
  piiRedaction: piiRedactionSettingsSchema.nullable(),
  retentionOverrides: retentionOverridesSchema.nullable(),
})

export type OrganizationRetentionValues = z.output<typeof organizationRetentionValuesSchema>

const organizationDataRetentionDataSchema = z.object({
  isEnterprise: z.boolean(),
  defaults: organizationRetentionValuesSchema,
  configured: organizationRetentionValuesSchema,
  effective: organizationRetentionValuesSchema,
})

export type OrganizationDataRetention = z.output<typeof organizationDataRetentionDataSchema>

const organizationDataRetentionResponseSchema = z.object({
  success: z.boolean(),
  data: organizationDataRetentionDataSchema,
})

/**
 * Session-policy bounds — the single source for the contract validation, the
 * server-side clamp (`@/lib/auth/session-policy`), and the settings UI.
 * `MIN_IDLE_TIMEOUT_HOURS` is twice the session refresh interval (`updateAge`,
 * 24h): a session records activity at most once per interval, so a floor of
 * one interval would sign out active users exactly at its boundary, and two
 * guarantee a refresh lands before the idle limit can.
 */
export const MIN_SESSION_LIFETIME_HOURS = 1
export const MIN_IDLE_TIMEOUT_HOURS = 48
export const MAX_SESSION_POLICY_HOURS = 8760

export const updateOrganizationSessionPolicyBodySchema = z.object({
  maxSessionHours: z
    .number()
    .int()
    .min(MIN_SESSION_LIFETIME_HOURS, 'Max session lifetime must be at least 1 hour')
    .max(MAX_SESSION_POLICY_HOURS, 'Max session lifetime cannot exceed 8760 hours (1 year)')
    .nullable(),
  idleTimeoutHours: z
    .number()
    .int()
    .min(
      MIN_IDLE_TIMEOUT_HOURS,
      'Idle timeout must be at least 48 hours — session activity is recorded at most once every 24 hours'
    )
    .max(MAX_SESSION_POLICY_HOURS, 'Idle timeout cannot exceed 8760 hours (1 year)')
    .nullable(),
})

export type UpdateOrganizationSessionPolicyBody = z.input<
  typeof updateOrganizationSessionPolicyBodySchema
>

const organizationSessionPolicyValuesSchema = z.object({
  maxSessionHours: z.number().int().nullable(),
  idleTimeoutHours: z.number().int().nullable(),
})

const organizationSessionPolicyDataSchema = z.object({
  isEnterprise: z.boolean(),
  configured: organizationSessionPolicyValuesSchema,
})

export type OrganizationSessionPolicy = z.output<typeof organizationSessionPolicyDataSchema>

const organizationSessionPolicyResponseSchema = z.object({
  success: z.boolean(),
  data: organizationSessionPolicyDataSchema,
})

const updateOrganizationSsoPolicyBodySchema = z.object({
  requireSso: z.boolean(),
})

const organizationSsoPolicyDataSchema = z.object({
  /** The stored setting. */
  requireSso: z.boolean(),
  /** Whether an identity provider could satisfy the requirement today. */
  hasVerifiedProvider: z.boolean(),
  /** Whether sign-in actually enforces it — false once the organization cannot satisfy it. */
  isEnforced: z.boolean(),
})

export type OrganizationSsoPolicy = z.output<typeof organizationSsoPolicyDataSchema>

const organizationSsoPolicyResponseSchema = z.object({
  success: z.boolean(),
  data: organizationSsoPolicyDataSchema,
})

const updateOrganizationTwoFactorPolicyBodySchema = z.object({
  requireTwoFactor: z.boolean(),
})

const organizationTwoFactorPolicyDataSchema = z.object({
  /** The stored setting. */
  requireTwoFactor: z.boolean(),
  /** Whether the organization's plan includes the requirement (always true when self-hosted). */
  isEntitled: z.boolean(),
  /** Whether sign-in actually enforces it — false once the organization leaves Enterprise. */
  isEnforced: z.boolean(),
  /**
   * Members who have not set up two-factor and would be asked to on their next sign-in. Shown to
   * owners and admins only; null for everyone else.
   */
  membersWithoutTwoFactor: z.number().int().nonnegative().nullable(),
  /** Whether the caller has two-factor set up, which turning the requirement on needs. */
  viewerHasTwoFactor: z.boolean(),
})

export type OrganizationTwoFactorPolicy = z.output<typeof organizationTwoFactorPolicyDataSchema>

const organizationTwoFactorPolicyResponseSchema = z.object({
  success: z.boolean(),
  data: organizationTwoFactorPolicyDataSchema,
})

const organizationDomainParamsSchema = z.object({
  id: z.string().min(1),
  domainId: z.string().min(1),
})

export type AddOrganizationDomainBody = z.input<typeof addOrganizationDomainBodySchema>

const organizationDomainStatusSchema = z.enum(['pending', 'verified'])

const organizationDomainSchema = z.object({
  id: z.string(),
  domain: z.string(),
  status: organizationDomainStatusSchema,
  verifiedAt: z.string().nullable(),
  /** DNS host the TXT record must live on (e.g. `_sim-challenge.acme.com`). */
  challengeHost: z.string(),
  /** Exact TXT record value the org must publish. Null for grandfathered/verified rows. */
  txtRecordValue: z.string().nullable(),
})

export type OrganizationDomain = z.output<typeof organizationDomainSchema>

const organizationDomainsDataSchema = z.object({
  isEnterprise: z.boolean(),
  domains: z.array(organizationDomainSchema),
})

export type OrganizationDomains = z.output<typeof organizationDomainsDataSchema>

const listOrganizationDomainsResponseSchema = z.object({
  success: z.boolean(),
  data: organizationDomainsDataSchema,
})

const organizationDomainResponseSchema = z.object({
  success: z.boolean(),
  data: z.object({ domain: organizationDomainSchema }),
})

const revokeOrganizationSessionsResponseSchema = z.object({
  success: z.boolean(),
  data: z.object({
    revokedSessions: z.number().int().min(0),
  }),
})

const transferOwnershipBodySchema = z.object({
  newOwnerUserId: z.string().min(1),
  alsoLeave: z.boolean().optional().default(false),
})

const rosterWorkspaceAccessSchema = domainRosterWorkspaceAccessSchema
const rosterMemberSchema = domainRosterMemberSchema
const rosterPendingInvitationSchema = domainRosterPendingInvitationSchema
const organizationRosterSchema = domainOrganizationRosterSchema

export const organizationMemberUsageSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    organizationId: z.string(),
    role: organizationRoleSchema,
    createdAt: z.string(),
    userName: z.string().nullable(),
    userEmail: z.string().nullable(),
    currentPeriodCost: numericResponseSchema.nullable().optional(),
    currentUsageLimit: numericResponseSchema.nullable().optional(),
    usageLimitUpdatedAt: z.string().nullable().optional(),
    billingPeriodStart: z.string().nullable().optional(),
    billingPeriodEnd: z.string().nullable().optional(),
  })
  .passthrough()

const listOrganizationMembersResponseSchema = z
  .object({
    success: z.boolean(),
    data: z.array(organizationMemberUsageSchema),
    total: z.number(),
    pagination: z.object({
      total: z.number().int().min(0),
      limit: z.number().int().min(1).max(100),
      offset: z.number().int().min(0),
      hasMore: z.boolean(),
    }),
    userRole: organizationRoleSchema,
    hasAdminAccess: z.boolean(),
  })
  .passthrough()

const successResponseSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .passthrough()

export const getOrganizationRosterContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/roster',
  params: organizationParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.boolean(),
      data: organizationRosterSchema,
    }),
  },
})

const removalImpactCredentialSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  type: z.string(),
  workspaceId: z.string(),
})

const memberRemovalImpactQuerySchema = z.object({
  userId: z.string().min(1, 'User ID is required'),
})

/**
 * Identity-bound credentials (OAuth accounts, personal env keys) the user owns
 * in organization workspaces. These stop working when the user's workspace
 * access is revoked and must be reconnected by a remaining member — removal is
 * never blocked, only disclosed.
 */
export const getMemberRemovalImpactContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/removal-impact',
  params: organizationParamsSchema,
  query: memberRemovalImpactQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      credentials: z.array(removalImpactCredentialSchema),
    }),
  },
})

export type RemovalImpactCredential = z.infer<typeof removalImpactCredentialSchema>

export const listOrganizationMembersContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/members',
  params: organizationParamsSchema,
  query: organizationMemberQuerySchema,
  response: {
    mode: 'json',
    schema: listOrganizationMembersResponseSchema,
  },
})

export const updateOrganizationMemberRoleContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/members/[memberId]',
  params: organizationMemberParamsSchema,
  body: updateOrganizationMemberRoleBodySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema.extend({
      data: z
        .object({
          id: z.string(),
          userId: z.string(),
          role: organizationRoleSchema,
          updatedBy: z.string(),
        })
        .passthrough()
        .optional(),
    }),
  },
})

export const removeOrganizationMemberContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/members/[memberId]',
  params: organizationMemberParamsSchema,
  response: {
    mode: 'json',
    schema: successResponseSchema.extend({
      data: z.record(z.string(), z.unknown()).optional(),
    }),
  },
})

/** Per-member credit usage + cap for the Manage Credits modal (values in credits). */
export const organizationMemberUsageLimitDataSchema = z.object({
  creditsUsed: z.number(),
  /** The cap that applies: the member's own, else the organization default; null for none. */
  creditLimit: z.number().nullable(),
  limitSource: z.enum(['member', 'organization_default', 'none']),
  /**
   * The member's own cap in credits; null when they follow the default. With
   * `limitSource: 'member'` a null here (and in `creditLimit`) means no cap applies to them.
   */
  memberCreditLimit: z.number().nullable(),
  defaultCreditLimit: z.number().nullable(),
  /** Billing cadence of the org's subscription, so the UI can label the usage window. */
  billingInterval: z.enum(['month', 'year']),
})

export const getOrganizationMemberUsageLimitContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/members/[memberId]/usage-limit',
  params: organizationMemberParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.boolean(),
      data: organizationMemberUsageLimitDataSchema,
    }),
  },
})

export const updateOrganizationMemberUsageLimitBodySchema = memberCreditLimitUpdateSchema

export const updateOrganizationMemberUsageLimitContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/members/[memberId]/usage-limit',
  params: organizationMemberParamsSchema,
  body: updateOrganizationMemberUsageLimitBodySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema.extend({
      data: z
        .object({
          creditLimit: z.number().nullable(),
        })
        .optional(),
    }),
  },
})

/** The organization's default member credit cap, in credits; null when it sets none. */
const organizationDefaultMemberUsageLimitSchema = z.object({
  creditLimit: z.number().nullable(),
})

export const getOrganizationDefaultMemberUsageLimitContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/usage-limits/default',
  params: organizationParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({ success: z.boolean(), data: organizationDefaultMemberUsageLimitSchema }),
  },
})

export const updateOrganizationDefaultMemberUsageLimitContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/usage-limits/default',
  params: organizationParamsSchema,
  body: defaultMemberCreditLimitUpdateSchema,
  response: {
    mode: 'json',
    schema: z.object({ success: z.boolean(), data: organizationDefaultMemberUsageLimitSchema }),
  },
})

export const transferOwnershipContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/transfer-ownership',
  params: organizationParamsSchema,
  body: transferOwnershipBodySchema,
  response: {
    mode: 'json',
    schema: z
      .object({
        success: z.boolean(),
        transferred: z.boolean(),
        left: z.boolean(),
        details: z.record(z.string(), z.unknown()).optional(),
      })
      .passthrough(),
  },
})

const organizationSeatInfoSchema = z.object({
  organizationId: z.string(),
  organizationName: z.string(),
  currentSeats: z.number(),
  maxSeats: z.number(),
  availableSeats: z.number(),
  subscriptionPlan: z.string(),
  canAddSeats: z.boolean(),
})
const getOrganizationQuerySchema = z.object({ include: z.string().max(100).optional() })
const getOrganizationResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    logo: z.string().nullable(),
    metadata: z.unknown().describe('Organization-defined JSON metadata.'),
    createdAt: z.string(),
    updatedAt: z.string(),
    seats: organizationSeatInfoSchema.optional(),
    seatAnalytics: organizationSeatInfoSchema.extend({ utilizationRate: z.number() }).optional(),
  }),
  userRole: organizationRoleSchema,
  hasAdminAccess: z.boolean(),
  chatAccess: z
    .object({
      mothershipAvailable: z.boolean(),
      searchAccess: z.object({
        sourceMirrored: z.boolean(),
        memberScoped: z.boolean(),
      }),
    })
    .optional(),
})
export const getOrganizationContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]',
  params: organizationParamsSchema,
  query: getOrganizationQuerySchema,
  response: { mode: 'json', schema: getOrganizationResponseSchema },
})

const organizationSurfaceResponseSchema = z.object({
  organization: z.object({
    id: z.string().min(1),
    name: z.string(),
    slug: z.string(),
    logo: z.string().nullable(),
    memberCount: z.number().int().nonnegative(),
    /** Member workspaces are enabled, or some remain. Resolved for administrators only. */
    hasMemberWorkspaces: z.boolean(),
    /** Some member workspace is active. Resolved for administrators only. */
    hasActiveMemberWorkspaces: z.boolean(),
  }),
  viewer: z.object({
    role: organizationRoleSchema,
    isAdmin: z.boolean(),
    canInviteMembers: z.boolean(),
    canConnectSearchIntegrations: z.boolean(),
    canUsePersonalApiKeys: z.boolean(),
    canUseSearchMcp: z.boolean(),
    /** Whether the organization's permission group allows Chat to use apps on a Mac. */
    canUseComputerUse: z.boolean(),
    /** Whether the viewer may connect a credential of their own rather than a shared one. */
    canConnectPersonalCredentials: z.boolean(),
    /** The apps and HTTPS origins OAuth sign-in accepts; `null` allows any app. */
    allowedOAuthApps: z.array(z.string()).nullable(),
    /** The knowledge connectors the viewer may add; `null` allows any connector. */
    allowedKnowledgeConnectors: z.array(z.string()).nullable(),
  }),
  mothershipAvailable: z.boolean(),
  searchAccess: z.object({
    sourceMirrored: z.boolean(),
    memberScoped: z.boolean(),
  }),
  connectedAccountsAvailable: z.boolean(),
  settingsFeatures: z.object({
    billingEnabled: z.boolean(),
    hasEnterprisePlan: z.boolean(),
    governanceActive: z.boolean(),
    hosted: z.boolean(),
    selfHosted: z.record(z.string(), z.boolean().optional()),
    personal: z.boolean(),
  }),
  deployment: deploymentShapeSchema,
  /** Which destinations the viewer's navigation lists; none of these authorizes the page behind it. */
  navFlags: z.object({
    meetings: z.boolean(),
    people: z.boolean(),
    simLinks: z.boolean(),
    benchmark: z.boolean(),
    platformAdmin: z.boolean(),
    anonymous: z.boolean(),
  }),
  featureFlags: z.object({
    dashboards: z.boolean(),
    'workflow-tests': z.boolean(),
    'mothership-model-selector': z.boolean(),
    'mothership-plan-mode': z.boolean(),
    'mothership-memory-spaces': z.boolean(),
    projects: z.boolean(),
  }),
  /** Settings sections the viewer may reach, from the same rule the legacy settings sidebar uses. */
  settingsSections: z.array(z.string().min(1)),
})
export type OrganizationSurfaceResponse = z.output<typeof organizationSurfaceResponseSchema>
/**
 * The viewer's surface in the organization named by `organizationId`, which the viewer must belong
 * to. Without one, the organization is resolved from their membership.
 */
export const getOrganizationSurfaceContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/surface',
  query: z.object({ organizationId: organizationIdSchema.optional() }),
  response: { mode: 'json', schema: organizationSurfaceResponseSchema },
})

export const updateOrganizationContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]',
  params: organizationParamsSchema,
  body: updateOrganizationBodySchema,
  response: {
    mode: 'json',
    schema: successResponseSchema.extend({
      data: z
        .object({
          id: z.string(),
          name: z.string(),
          slug: z.string().nullable(),
          logo: z.string().nullable(),
          updatedAt: z.string(),
        })
        .passthrough()
        .optional(),
    }),
  },
})

export const getOrganizationDataRetentionContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/data-retention',
  params: organizationParamsSchema,
  response: {
    mode: 'json',
    schema: organizationDataRetentionResponseSchema,
  },
})

export const updateOrganizationDataRetentionContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/data-retention',
  params: organizationParamsSchema,
  body: updateOrganizationDataRetentionBodySchema,
  response: {
    mode: 'json',
    schema: organizationDataRetentionResponseSchema,
  },
})

export const getOrganizationSessionPolicyContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/session-policy',
  params: organizationParamsSchema,
  response: {
    mode: 'json',
    schema: organizationSessionPolicyResponseSchema,
  },
})

export const updateOrganizationSessionPolicyContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/session-policy',
  params: organizationParamsSchema,
  body: updateOrganizationSessionPolicyBodySchema,
  response: {
    mode: 'json',
    schema: organizationSessionPolicyResponseSchema,
  },
})

export const getOrganizationSsoPolicyContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/sso-policy',
  params: organizationParamsSchema,
  response: {
    mode: 'json',
    schema: organizationSsoPolicyResponseSchema,
  },
})

export const updateOrganizationSsoPolicyContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/sso-policy',
  params: organizationParamsSchema,
  body: updateOrganizationSsoPolicyBodySchema,
  response: {
    mode: 'json',
    schema: organizationSsoPolicyResponseSchema,
  },
})

export const getOrganizationTwoFactorPolicyContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/two-factor-policy',
  params: organizationParamsSchema,
  response: {
    mode: 'json',
    schema: organizationTwoFactorPolicyResponseSchema,
  },
})

export const updateOrganizationTwoFactorPolicyContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/two-factor-policy',
  params: organizationParamsSchema,
  body: updateOrganizationTwoFactorPolicyBodySchema,
  response: {
    mode: 'json',
    schema: organizationTwoFactorPolicyResponseSchema,
  },
})

export const revokeOrganizationSessionsContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/sessions/revoke',
  params: organizationParamsSchema,
  response: {
    mode: 'json',
    schema: revokeOrganizationSessionsResponseSchema,
  },
})

export const listOrganizationDomainsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/domains',
  params: organizationParamsSchema,
  response: {
    mode: 'json',
    schema: listOrganizationDomainsResponseSchema,
  },
})

export const addOrganizationDomainContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/domains',
  params: organizationParamsSchema,
  body: addOrganizationDomainBodySchema,
  response: {
    mode: 'json',
    schema: organizationDomainResponseSchema,
  },
})

export const verifyOrganizationDomainContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/domains/[domainId]/verify',
  params: organizationDomainParamsSchema,
  response: {
    mode: 'json',
    schema: organizationDomainResponseSchema,
  },
})

export const removeOrganizationDomainContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/domains/[domainId]',
  params: organizationDomainParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({ success: z.boolean() }),
  },
})

const organizationPlanSeatsResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    organizationId: z.string().min(1),
    subscriptionPlan: z.string().min(1).nullable(),
    subscriptionStatus: z.string().nullable(),
    totalSeats: z.number().int().nonnegative(),
    usedSeats: z.number().int().nonnegative(),
    membersTotal: z.number().int().nonnegative(),
    hasEnterprisePlan: z.boolean(),
    seatCapKind: z.enum(['fixed', 'baseline', 'on-demand']).nullable(),
  }),
})

/** Primary-backed plan access and canonical member/invitation seat reservations. */
export type OrganizationPlanSeatsResponse = z.output<typeof organizationPlanSeatsResponseSchema>

/** Lightweight settings read that excludes usage-ledger aggregates. */
export const getOrganizationPlanSeatsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/billing-plan',
  params: organizationParamsSchema,
  response: {
    mode: 'json',
    schema: organizationPlanSeatsResponseSchema,
  },
})

const organizationBillingSummarySchema = z.object({
  organizationId: z.string().min(1),
  /**
   * `personal`: a personal organization, whose billing is its owner's own subscription, credits
   * and usage limit, managed through the account billing APIs.
   */
  billingScope: z.enum(['organization', 'personal']),
  subscriptionState: z.enum(['active', 'free', 'lapsed']),
  subscriptionPlan: z.string().min(1),
  subscriptionStatus: z.string().nullable(),
  creditBalance: z.number(),
  billingInterval: z.enum(['month', 'year']),
  cancelAtPeriodEnd: z.boolean(),
  totalSeats: z.number().int().min(0),
  /** Null when the period's usage could not be read in time; the rest of the summary still holds. */
  totalCurrentUsage: z.number().min(0).nullable(),
  totalUsageLimit: z.number().min(0),
  minimumBillingAmount: z.number().min(0),
  billingPeriodEnd: z.string().nullable(),
  billingBlocked: z.boolean(),
  billingBlockedReason: z.enum(['payment_failed', 'dispute']).nullable(),
  blockedByOrgOwner: z.boolean(),
  userRole: z.enum(['admin', 'owner']),
  /** Whether the organization holds a sponsorship, so the page reads its terms. */
  sponsored: z.boolean(),
  enterpriseSelfServe: z
    .object({
      contractSeats: z.number().int().min(0),
      seatPriceCents: z.number().int().positive(),
      includedUsage: z.number().min(0),
      peakExtraSeats: z.number().int().min(0),
    })
    .nullable(),
})

export type OrganizationBillingSummary = z.output<typeof organizationBillingSummarySchema>

/**
 * Marks the billing page Stripe returns to after the customer saves a payment method, so the page
 * keeps checking until the webhook has switched the contract to automatic payment.
 */
export const AUTO_PAY_RETURN_PARAM = 'autopay'

const enterprisePaymentMethodSchema = z.object({
  collectionMethod: z.enum(['charge_automatically', 'send_invoice']),
  paymentMethod: z
    .object({
      type: z.enum(['card', 'us_bank_account', 'other']),
      label: z.string(),
    })
    .nullable(),
})

/** How a self-serve Enterprise contract pays; organization admins and owners only. */
export const getOrganizationPaymentMethodContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/payment-method',
  params: organizationParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      data: enterprisePaymentMethodSchema,
    }),
  },
})

/** Opens Stripe's page that saves a payment method and turns on auto-pay for the contract. */
export const startOrganizationAutoPayContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/payment-method',
  params: organizationParamsSchema,
  body: z.object({ returnUrl: z.string().url() }),
  response: {
    mode: 'json',
    schema: z.object({ url: z.string().url() }),
  },
})

export const getOrganizationBillingSummaryContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/billing-summary',
  params: organizationParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      data: organizationBillingSummarySchema,
    }),
  },
})

export const updateOrganizationUsageLimitContract = defineRouteContract({
  method: 'PUT',
  path: '/api/usage',
  body: z.object({
    context: z.literal('organization'),
    organizationId: z.string().min(1),
    limit: z.number().min(0, 'Limit must be a non-negative number'),
  }),
  response: {
    mode: 'json',
    schema: z
      .object({
        success: z.boolean(),
        context: z.literal('organization'),
        userId: z.string(),
        organizationId: z.string(),
        data: organizationBillingDataSchema.nullable(),
      })
      .passthrough(),
  },
})

export type OrganizationRoster = z.infer<typeof organizationRosterSchema>
export type RosterWorkspaceAccess = z.infer<typeof rosterWorkspaceAccessSchema>
export type RosterMember = z.infer<typeof rosterMemberSchema>
export type RosterPendingInvitation = z.infer<typeof rosterPendingInvitationSchema>
export type OrganizationMemberUsageLimitData = z.infer<
  typeof organizationMemberUsageLimitDataSchema
>
