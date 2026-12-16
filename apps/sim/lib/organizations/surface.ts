import { cache } from 'react'
import { db } from '@sim/db'
import { member, type OrganizationKind, organization } from '@sim/db/schema'
import { count, eq } from 'drizzle-orm'
import type { OrganizationRole } from '@/lib/api/contracts/primitives'
import type { DeploymentShape } from '@/lib/api/contracts/workspaces'
import { isOrganizationOnEnterprisePlan } from '@/lib/billing/core/subscription'
import { resolveServerDeploymentShape } from '@/lib/core/config/deployment-shape.server'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { resolveKnowledgeAccessAvailability } from '@/lib/knowledge/access/availability'
import { isMeetingsEnabled } from '@/lib/meetings/feature-flag'
import {
  type OrganizationChatAccess,
  projectOrganizationChatAccess,
} from '@/lib/organizations/chat-access'
import { readOrganizationMemberWorkspacePresence } from '@/lib/organizations/queries'
import { getOrganizationSettingsAccess } from '@/lib/organizations/settings-access'
import { capabilityDeniedBy } from '@/lib/permission-groups/capability-assertions'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import {
  getUserPermissionConfigForOrganization,
  isOrganizationPermissionRegimeActive,
} from '@/lib/permission-groups/resolve.server'
import {
  getOrganizationSettingsFeatures,
  type OrganizationSettingsFeatures,
} from '@/lib/settings/section-availability'

interface OrganizationSurfaceOrganization {
  id: string
  name: string
  slug: string
  logo: string | null
  /** A personal organization offers no team management or Enterprise configuration. */
  kind: OrganizationKind
}

interface OrganizationSurfaceViewer {
  /** The user this context was authorized for, known at first paint with no session read. */
  userId: string
  role: OrganizationRole
  isAdmin: boolean
  canInviteMembers: boolean
  canConnectSearchIntegrations: boolean
  canUsePersonalApiKeys: boolean
  canUseSearchMcp: boolean
  canUseComputerUse: boolean
  canConnectPersonalCredentials: boolean
  /** The organization policy's `allowedOAuthApps`: `null` allows any app. */
  allowedOAuthApps: string[] | null
  /** The organization policy's `allowedKnowledgeConnectors`: `null` allows any connector. */
  allowedKnowledgeConnectors: string[] | null
}

/**
 * What deciding a page takes: the routed organization's identity, the viewer's standing in it, and
 * the server-resolved deployment shape. A `null` result is an explicit access denial: the viewer is
 * not a member, or there is no such organization.
 */
export interface OrganizationSurfaceGate extends OrganizationChatAccess {
  organization: OrganizationSurfaceOrganization
  viewer: OrganizationSurfaceViewer
  connectedAccountsAvailable: boolean
  meetingsAvailable: boolean
  deployment: DeploymentShape
}

/**
 * Everything the organization surface (`/o/[organizationId]`) hands its client: the
 * {@link OrganizationSurfaceGate} plus what only the shell draws, which pages reached by client
 * navigation have no use for. Read by the layout, not by each page.
 */
export interface OrganizationSurfaceContext extends Omit<OrganizationSurfaceGate, 'organization'> {
  organization: OrganizationSurfaceOrganization & {
    memberCount: number
    /**
     * Whether the organization has member workspaces to browse: they are enabled, or some remain,
     * retired ones included. Resolved for administrators only; false for others.
     */
    hasMemberWorkspaces: boolean
    /**
     * Whether any member workspace is active, so a member may have one to open, even after
     * provisioning was turned off. Resolved for administrators only; false for others.
     */
    hasActiveMemberWorkspaces: boolean
  }
  settingsFeatures: OrganizationSettingsFeatures
}

export function canConnectSearchIntegrations(config: PermissionGroupConfig | null): boolean {
  return (
    !capabilityDeniedBy('integrations.manage', config) &&
    !capabilityDeniedBy('knowledge.use', config)
  )
}

/**
 * Resolves the gate from membership in the organization named by the route. Session
 * active-organization state is intentionally not consulted: it describes the viewer's account, not
 * the organization being viewed.
 */
async function resolveOrganizationSurfaceGate(
  organizationId: string,
  userId: string
): Promise<OrganizationSurfaceGate | null> {
  const [access, [row]] = await Promise.all([
    getOrganizationSettingsAccess(organizationId, userId),
    db
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        logo: organization.logo,
        kind: organization.kind,
      })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1),
  ])
  if (!access.isMember || access.role === null || !row) return null

  const [config, connectedAccountsAvailable, meetingsAvailable, searchAccess] = await Promise.all([
    getUserPermissionConfigForOrganization(organizationId),
    isScopedCredentialGroupsAvailable({ kind: 'organization', organizationId }),
    isMeetingsEnabled(organizationId),
    resolveKnowledgeAccessAvailability({ organizationId }),
  ])
  const deployment = resolveServerDeploymentShape()
  return {
    organization: {
      id: row.id,
      name: row.name,
      slug: row.slug,
      logo: row.logo ?? null,
      kind: row.kind,
    },
    viewer: {
      userId,
      role: access.role,
      isAdmin: access.isAdmin,
      /** A personal organization holds only its owner; the server refuses its invitations. */
      canInviteMembers:
        access.isAdmin &&
        row.kind !== 'personal' &&
        !deployment.invitationsDisabled &&
        !capabilityDeniedBy('invitations.send', config),
      canConnectSearchIntegrations: canConnectSearchIntegrations(config),
      canUsePersonalApiKeys:
        !capabilityDeniedBy('personal_api_key.use', config) &&
        !capabilityDeniedBy('api_keys.manage', config),
      canUseSearchMcp:
        !capabilityDeniedBy('oauth_apps.use', config) &&
        !capabilityDeniedBy('knowledge.use', config),
      canUseComputerUse: !capabilityDeniedBy('computer_use.use', config),
      canConnectPersonalCredentials: !capabilityDeniedBy('credentials.personal', config),
      allowedOAuthApps: config?.allowedOAuthApps ?? null,
      allowedKnowledgeConnectors: config?.allowedKnowledgeConnectors ?? null,
    },
    connectedAccountsAvailable,
    meetingsAvailable,
    ...projectOrganizationChatAccess({ config, searchAccess }),
    deployment,
  }
}

/** Request-memoized gate, so a page and the layout above it share one membership lookup. */
export const getOrganizationSurfaceGate = cache(resolveOrganizationSurfaceGate)

async function resolveOrganizationSurfaceContext(
  organizationId: string,
  userId: string
): Promise<OrganizationSurfaceContext | null> {
  const gate = await getOrganizationSurfaceGate(organizationId, userId)
  if (!gate) return null

  const { deployment, viewer } = gate
  const [[counts], hasEnterprisePlan, governanceActive, memberWorkspacePresence] =
    await Promise.all([
      db
        .select({
          memberCount: count(member.id),
          memberWorkspacesEnabled: organization.memberWorkspacesEnabled,
        })
        .from(organization)
        .leftJoin(member, eq(member.organizationId, organization.id))
        .where(eq(organization.id, organizationId))
        .groupBy(organization.id),
      (deployment.hosted || deployment.billingEnabled) && viewer.isAdmin
        ? isOrganizationOnEnterprisePlan(organizationId)
        : Promise.resolve(false),
      /**
       * Access Control stays listed while a payment is failing, because its rules still apply.
       *
       * Resolved rather than rejected on a read failure: this value only decides whether a nav item
       * is drawn, and it is shared by every organization page — letting it throw would take home,
       * chat and search down with the billing table. The page and the management API read the same
       * regime and still fail closed, so a listed item cannot be used to reach anything.
       */
      deployment.hosted && viewer.isAdmin
        ? isOrganizationPermissionRegimeActive(organizationId).catch(() => false)
        : Promise.resolve(false),
      /** A personal organization never holds member workspaces. */
      viewer.isAdmin && gate.organization.kind === 'team'
        ? readOrganizationMemberWorkspacePresence(organizationId)
        : Promise.resolve({ any: false, active: false }),
    ])
  if (!counts) return null
  return {
    ...gate,
    organization: {
      ...gate.organization,
      memberCount: counts.memberCount,
      hasMemberWorkspaces:
        viewer.isAdmin && (counts.memberWorkspacesEnabled || memberWorkspacePresence.any),
      hasActiveMemberWorkspaces: memberWorkspacePresence.active,
    },
    settingsFeatures: getOrganizationSettingsFeatures(
      hasEnterprisePlan,
      deployment,
      governanceActive,
      gate.organization.kind === 'personal'
    ),
  }
}

/** Request-memoized surface context for the layout, sharing its membership lookup with the page's gate. */
export const getOrganizationSurfaceContext = cache(resolveOrganizationSurfaceContext)
