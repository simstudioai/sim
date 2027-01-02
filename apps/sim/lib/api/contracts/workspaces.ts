import { REGISTRATION_MODES } from '@sim/deployment-config/registration'
import { z } from 'zod'
import { nonEmptyIdSchema, organizationRoleSchema } from '@/lib/api/contracts/primitives'
import { type ContractJsonResponse, defineRouteContract } from '@/lib/api/contracts/types'
import { createWorkspaceInputSchema } from '@/lib/workspaces/create-input'
import { workspacePermissionUpdatesSchema } from '@/lib/workspaces/permissions/input'

const workspaceScopeSchema = z.enum(['active', 'archived', 'all'])
const workspaceModeSchema = z.enum(['personal', 'organization', 'grandfathered_shared'])
export const workspacePermissionSchema = z.enum(['admin', 'write', 'read'])
export type WorkspacePermission = z.output<typeof workspacePermissionSchema>

export const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string().optional(),
  logoUrl: z.string().nullable().optional(),
  ownerId: z.string(),
  organizationId: z.string().nullable(),
  workspaceMode: workspaceModeSchema,
  role: z.string().optional(),
  membershipId: z.string().optional(),
  permissions: workspacePermissionSchema.nullable().optional(),
  /**
   * The viewer holds admin here through their organization role rather than a
   * permission row, so they cannot leave. Optional because not every workspace
   * response builder resolves organization standing.
   */
  isOrgAdmin: z.boolean().optional(),
  billedAccountUserId: z.string().nullable().optional(),
  allowPersonalApiKeys: z.boolean().optional(),
  storageUsedBytes: z.number().nonnegative().optional(),
  inboxEnabled: z.boolean().optional(),
  inboxAddress: z.string().nullable().optional(),
  inboxProviderId: z.string().nullable().optional(),
  inboxSecretScope: z.string().optional(),
  inboxMountedSecrets: z.array(z.string()).optional(),
  archivedAt: z.string().datetime().nullable().optional(),
  organizationAssignedAt: z.string().datetime().nullable().optional(),
  forkSyncNewWorkflowsExcluded: z.boolean().optional(),
  /** Created by the organization through its API: only organization owners and admins delete it. */
  managedByOrganization: z.boolean().optional(),
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
  inviteMembersEnabled: z.boolean().optional(),
  inviteDisabledReason: z.string().nullable().optional(),
  inviteUpgradeRequired: z.boolean().optional(),
  // Source workspace id when this was created as a fork (null otherwise). Optional
  // because not every workspace response builder includes the column.
  forkedFromWorkspaceId: z.string().nullable().optional(),
})

export type Workspace = z.output<typeof workspaceSchema>

/**
 * One row of `GET /api/workspaces`: what the switcher, sidebar and workspace
 * pickers render for every workspace the viewer reaches. Settings-only columns
 * (inbox, storage, billing, fork) come from `GET /api/workspaces/[id]`, so the
 * list stays small for viewers who reach thousands of workspaces.
 */
export const workspaceSummarySchema = workspaceSchema.pick({
  id: true,
  name: true,
  color: true,
  logoUrl: true,
  ownerId: true,
  organizationId: true,
  workspaceMode: true,
  role: true,
  permissions: true,
  isOrgAdmin: true,
  managedByOrganization: true,
  archivedAt: true,
  inviteMembersEnabled: true,
  inviteDisabledReason: true,
  inviteUpgradeRequired: true,
})

export type WorkspaceSummary = z.output<typeof workspaceSummarySchema>

const workspaceCreationPolicySchema = z.object({
  canCreate: z.boolean(),
  workspaceMode: workspaceModeSchema,
  organizationId: z.string().nullable(),
  maxWorkspaces: z.number().nullable(),
  currentWorkspaceCount: z.number(),
  reason: z.string().nullable(),
  /**
   * Machine-readable discriminant for blocked states whose correct user-facing
   * copy the workspace mode alone cannot determine.
   */
  blockedReasonCode: z
    .enum(['organization-subscription-inactive', 'permission-group-denied'])
    .optional(),
})

export type WorkspaceCreationPolicy = z.output<typeof workspaceCreationPolicySchema>

export const listWorkspacesQuerySchema = z.object({
  scope: workspaceScopeSchema.default('active'),
})

export type WorkspaceQueryScope = NonNullable<z.input<typeof listWorkspacesQuerySchema>['scope']>

const createWorkspaceBodySchema = createWorkspaceInputSchema

export const workspaceParamsSchema = z.object({
  id: z.string().min(1),
})

export const updateWorkspaceBodySchema = z.object({
  name: z.string().trim().min(1).optional(),
  logoUrl: z
    .string()
    .refine((val) => val.startsWith('/') || val.startsWith('https://'), {
      message: 'Logo URL must be an absolute path or HTTPS URL',
    })
    .nullable()
    .optional(),
  /**
   * Turns a stored refusal of personal API keys back off. Never newly refused here: permission
   * groups restrict personal keys.
   */
  allowPersonalApiKeys: z
    .literal(true, {
      error: 'Personal API keys can only be allowed here; restrict them with a permission group',
    })
    .optional(),
})

export const deleteWorkspaceBodySchema = z.object({})

const workspaceUserSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  image: z.string().nullable(),
  permissionType: workspacePermissionSchema,
  isExternal: z.boolean(),
  joinedAt: z.string(),
  roleSource: z.enum(['owner', 'explicit', 'org-admin']),
  isOrgAdmin: z.boolean(),
  isBilledAccount: z.boolean(),
})

const workspacePermissionsViewerSchema = z.object({
  userId: z.string(),
  isAdmin: z.boolean(),
  permissionType: workspacePermissionSchema,
})

const workspacePermissionsResponseSchema = z.object({
  users: z.array(workspaceUserSchema),
  total: z.number().int(),
  viewer: workspacePermissionsViewerSchema.optional(),
})

export type WorkspacePermissions = z.output<typeof workspacePermissionsResponseSchema>

/**
 * Role changes for users who are **already** workspace members. The route
 * rejects any `userId` without an existing workspace permission row — adding a
 * collaborator goes through the invitation flow, which owns the plan, seat, and
 * consent gates this endpoint has no way to apply.
 */
export const updateWorkspacePermissionsBodySchema = workspacePermissionUpdatesSchema

const workspaceMemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  image: z.string().nullable(),
})

export type WorkspaceMember = z.output<typeof workspaceMemberSchema>

export const listWorkspacesContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces',
  query: listWorkspacesQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      /** Most recently visited first, then newest first. */
      workspaces: z.array(workspaceSummarySchema),
      lastActiveWorkspaceId: z.string().nullable(),
      /**
       * Workspace ids the viewer pinned in the switcher, from `pinned_item`. May
       * name workspaces absent from `workspaces` (archived, or access since
       * removed); clients look pins up per rendered workspace, so unmatched ids
       * are inert and the pin survives if access is restored.
       */
      pinnedWorkspaceIds: z.array(z.string()).default([]),
      creationPolicy: workspaceCreationPolicySchema.nullable(),
      /**
       * Set when the viewer has no workspace, cannot create one, and belongs to an
       * organization whose surface can serve them instead of a blocked picker.
       */
      forwardOrganizationId: z.string().optional(),
    }),
  },
})

export const recordWorkspaceVisitContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/visit',
  params: workspaceParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({ success: z.literal(true) }),
  },
})

export const createWorkspaceContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces',
  body: createWorkspaceBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      workspace: workspaceSchema,
    }),
  },
})

export const getWorkspaceContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]',
  params: workspaceParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      workspace: workspaceSchema,
    }),
  },
})

/**
 * Subscription access fields of the workspace's billed account (its OWNER's
 * rolled-up plan) — the workspace-scoped counterpart to the viewer `/api/billing`
 * data. Feed to `getSubscriptionAccessState` to gate workspace features on the
 * owner's plan instead of the signed-in viewer's. No usage/credit data.
 */
const workspaceOwnerBillingSchema = z.object({
  plan: z.string(),
  status: z.string().nullable(),
  isPaid: z.boolean(),
  isPro: z.boolean(),
  isTeam: z.boolean(),
  isEnterprise: z.boolean(),
  isOrgScoped: z.boolean(),
  organizationId: z.string().nullable(),
  billingInterval: z.enum(['month', 'year']),
  billingBlocked: z.boolean(),
  billingBlockedReason: z.enum(['payment_failed', 'dispute']).nullable(),
})

export type WorkspaceOwnerBilling = z.output<typeof workspaceOwnerBillingSchema>

/**
 * Enterprise features as this deployment's configuration resolves them (the registry in
 * `@sim/deployment-config/enterprise-features`, resolved in `@/lib/core/config/env-flags`).
 * `sandboxes` is availability (entitlement and a ready provider), not the entitlement alone.
 */
const deploymentFeaturesSchema = z.object({
  accessControl: z.boolean(),
  auditLogs: z.boolean(),
  /** Optional for rolling compatibility with app versions that predate projecting it. */
  credentialGroups: z.boolean().optional(),
  customBlocks: z.boolean(),
  dataDrains: z.boolean(),
  dataRetention: z.boolean(),
  /** Optional for rolling compatibility with app versions that predate projecting it. */
  forking: z.boolean().optional(),
  inbox: z.boolean(),
  /** Optional for rolling compatibility with app versions that predate projecting it. */
  organizations: z.boolean().optional(),
  sandboxes: z.boolean(),
  scim: z.boolean(),
  sessionPolicies: z.boolean(),
  sso: z.boolean(),
  usageMonitoring: z.boolean(),
})

export type DeploymentFeatures = z.output<typeof deploymentFeaturesSchema>

/**
 * The deployment's shape, resolved on the server. The root layout projects it onto
 * `<html>` and the workspace host context carries it per request; browser code reads
 * it from there rather than from the `env-flags` module constants, which freeze at
 * module init, and on a document that never ran the root layout — Next's bare
 * `__next_error__` 404 shell, or `global-error` — stay at self-hosted defaults for the
 * life of the tab, including after the app recovers in place. See
 * `@/lib/core/config/deployment-shape`.
 */
export const deploymentShapeSchema = z.object({
  hosted: z.boolean(),
  billingEnabled: z.boolean(),
  chatEnabled: z.boolean(),
  azureConfigured: z.boolean(),
  cohereConfigured: z.boolean(),
  features: deploymentFeaturesSchema,
  /**
   * `REGISTRATION_MODE`, resolved on the server. Optional for rolling compatibility
   * with app versions that predate projecting it; readers treat absent as `open`.
   */
  registrationMode: z.enum(REGISTRATION_MODES).optional(),
  /**
   * Server-only switches, resolved on the server and projected for the browser. Optional
   * for rolling compatibility with app versions that predate projecting them; readers
   * treat absent as `false`. `e2bEnabled` means the selected sandbox provider runs Pi's
   * cloud modes; it keeps the name it had before providers were selectable.
   * `remoteCodeEnabled` means the selected provider runs Function code (Python, Shell,
   * JavaScript with imports), independent of the custom-Sandbox entitlement.
   */
  e2bEnabled: z.boolean().optional(),
  remoteCodeEnabled: z.boolean().optional(),
  slackExtendedScopes: z.boolean().optional(),
  invitationsDisabled: z.boolean().optional(),
  /**
   * Whether an email provider is configured. Optional for rolling compatibility; readers treat
   * absent as `true`.
   */
  emailConfigured: z.boolean().optional(),
  publicApiDisabled: z.boolean().optional(),
  /**
   * Whether a Bedrock call without AWS keys or a saved AWS credential may sign with the
   * deployment's own AWS credentials (`BEDROCK_USE_DEPLOYMENT_CREDENTIALS`); when true the
   * Bedrock key fields are hidden while empty. Never true on hosted Sim. Optional for rolling compatibility
   * with app versions that predate projecting it; readers treat absent as `false`.
   */
  bedrockDeploymentCredentials: z.boolean().optional(),
  /**
   * The model each built-in declared default runs on this deployment (`resolveModelDefaults`),
   * keyed by the declared default: the Agent, Router and Evaluator default maps to the
   * deployment's default model (`DEFAULT_MODEL`, checked against the catalog and the
   * deployment's model settings), and Pi's to the first model Pi can run here, or `''` when it
   * can run none, so the field starts empty. A model field
   * declaring a key starts on, and when empty runs, its value. Projected only by
   * `resolveServerDeploymentShape`, since the catalog is too heavy for the browser's graph.
   * Optional for rolling compatibility; readers treat an absent map or key as the declared default.
   */
  modelDefaults: z.record(z.string(), z.string()).optional(),
  /**
   * Whether signing up joins everyone to one organization (`INSTANCE_ORG_NAME`), with Platform
   * access and ahead of SSO or a directory, whose access for new members then never applies.
   * Projected only by `resolveServerDeploymentShape`. Optional for rolling compatibility; readers
   * treat absent as `false`.
   */
  instanceOrganization: z.boolean().optional(),
})

export type DeploymentShape = z.output<typeof deploymentShapeSchema>

const workspaceHostContextSchema = z.object({
  workspace: z.object({
    id: nonEmptyIdSchema,
    name: z.string().min(1),
    workspaceMode: workspaceModeSchema,
    billedAccountUserId: nonEmptyIdSchema,
    /** Optional for rolling compatibility with app versions that predate API-key policy projection. */
    allowPersonalApiKeys: z.boolean().optional(),
  }),
  hostOrganizationId: nonEmptyIdSchema.nullable(),
  ownerBilling: workspaceOwnerBillingSchema,
  viewer: z.object({
    permission: workspacePermissionSchema,
    isHostOrganizationMember: z.boolean(),
    isHostOrganizationAdmin: z.boolean(),
    /** Optional for rolling compatibility with app versions that predate organization-role projection. */
    organizationRole: organizationRoleSchema.nullable().optional(),
  }),
  features: z
    .object({
      credentialGroups: z.boolean(),
      /** Optional for rolling compatibility with app versions that predate the flag. */
      organizationSearch: z.boolean().optional(),
      /** Optional for rolling compatibility with app versions that predate the flag. */
      knowledgeMemberAccess: z.boolean().optional(),
      /** Optional for rolling compatibility with app versions that predate administrator mode. */
      knowledgeSourceMirroredAccess: z.boolean().optional(),
      /**
       * Whether the workspace payer may use Chat. Optional for rolling compatibility; absent
       * leaves the composer open, and run admission still decides.
       */
      chat: z.boolean().optional(),
    })
    .optional(),
  /** Optional for rolling compatibility with app versions that predate deployment projection. */
  deployment: deploymentShapeSchema.optional(),
})

export type WorkspaceHostContext = z.output<typeof workspaceHostContextSchema>

export const getWorkspaceHostContextContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/host-context',
  params: workspaceParamsSchema,
  response: {
    mode: 'json',
    schema: workspaceHostContextSchema,
  },
})

const workspaceCreditAvailabilitySchema = z.object({
  remainingDollars: z.number().nonnegative().nullable(),
  scope: z.enum(['payer', 'member', 'workspace', 'effective']),
})

export type WorkspaceCreditAvailability = z.output<typeof workspaceCreditAvailabilitySchema>

export const getWorkspaceCreditAvailabilityContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/credit-availability',
  params: workspaceParamsSchema,
  response: {
    mode: 'json',
    schema: workspaceCreditAvailabilitySchema,
  },
})

const workspaceUsageGateSchema = z.object({
  isExceeded: z.boolean(),
  message: z.string().min(1).nullable(),
  scope: z.enum(['actor', 'payer', 'member', 'workspace']).nullable(),
})

export type WorkspaceUsageGate = z.output<typeof workspaceUsageGateSchema>

export const getWorkspaceUsageGateContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/usage-gate',
  params: workspaceParamsSchema,
  response: {
    mode: 'json',
    schema: workspaceUsageGateSchema,
  },
})

const updateWorkspaceResponseSchema = z.object({
  workspace: workspaceSchema,
})

export const updateWorkspaceContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/workspaces/[id]',
  params: workspaceParamsSchema,
  body: updateWorkspaceBodySchema,
  response: {
    mode: 'json',
    schema: updateWorkspaceResponseSchema,
  },
})

/** `PUT` is a legacy alias of {@link updateWorkspaceContract} with the same partial-update semantics. */
export const updateWorkspacePutContract = defineRouteContract({
  method: 'PUT',
  path: '/api/workspaces/[id]',
  params: workspaceParamsSchema,
  body: updateWorkspaceBodySchema,
  response: {
    mode: 'json',
    schema: updateWorkspaceResponseSchema,
  },
})

export const deleteWorkspaceContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/[id]',
  params: workspaceParamsSchema,
  body: deleteWorkspaceBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

export const getWorkspacePermissionsContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/permissions',
  params: workspaceParamsSchema,
  response: {
    mode: 'json',
    schema: workspacePermissionsResponseSchema,
  },
})

export const updateWorkspacePermissionsContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/workspaces/[id]/permissions',
  params: workspaceParamsSchema,
  body: updateWorkspacePermissionsBodySchema,
  /**
   * Acknowledgement only. The roster this used to echo was discarded by every
   * caller — the members list is owned by the GET above and refetched on
   * settle — so building it cost three queries per role change and made a
   * post-commit read failure able to report an applied change as a 500.
   */
  response: {
    mode: 'json',
    schema: z.object({ message: z.string() }),
  },
})

export const getWorkspaceMembersContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/members',
  params: workspaceParamsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      members: z.array(workspaceMemberSchema),
    }),
  },
})

export type WorkspacesResponse = ContractJsonResponse<typeof listWorkspacesContract>
