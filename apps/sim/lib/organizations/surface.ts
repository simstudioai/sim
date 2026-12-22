import { cache } from 'react'
import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { member, organization, session } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isSearchOnlySeat } from '@sim/platform-authz/predicates'
import { getErrorMessage } from '@sim/utils/errors'
import { and, asc, count, eq } from 'drizzle-orm'
import {
  getOrganizationSettingsFeatures,
  type OrganizationSettingsFeatures,
} from '@/components/settings/navigation'
import type { OrganizationRole } from '@/lib/api/contracts/primitives'
import type { DeploymentShape } from '@/lib/api/contracts/workspaces'
import { isOrganizationOnEnterprisePlan } from '@/lib/billing/core/subscription'
import { resolveServerDeploymentShape } from '@/lib/core/config/deployment-shape.server'
import { isInvitationsDisabled } from '@/lib/core/config/env-flags'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { readSettings as readGleanImportSettings } from '@/lib/glean/import/settings'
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

const logger = createLogger('OrganizationSurface')

/**
 * Whether an admin has ever set importing from Glean up. Turning it off does not undo that: every
 * member still finds the page, which says that it is off or holds their report. It only decides what
 * is shown, so a failed read must not take every organization page down.
 */
async function isGleanImportSetUp(organizationId: string): Promise<boolean> {
  try {
    return (await readGleanImportSettings(organizationId)) !== null
  } catch (error) {
    logger.warn('Failed to read the Glean import settings', {
      organizationId,
      error: getErrorMessage(error),
    })
    return false
  }
}

interface OrganizationSurfaceOrganization {
  id: string
  name: string
  slug: string
  logo: string | null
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

interface OrganizationSurfaceViewer {
  userId: string
  role: OrganizationRole
  isAdmin: boolean
  canInviteMembers: boolean
  canConnectSearchIntegrations: boolean
  canUseSearchMcp: boolean
  canConnectPersonalCredentials: boolean
  /** The organization policy's `allowedOAuthApps`: `null` allows any app. */
  allowedOAuthApps: string[] | null
  /** The organization policy's `allowedKnowledgeConnectors`: `null` allows any connector. */
  allowedKnowledgeConnectors: string[] | null
}

/**
 * Everything the organization surface (`/o/[organizationId]`) needs before it renders:
 * the routed organization's identity, the viewer's standing in it, and the
 * server-resolved deployment shape its client code reads. A `null`
 * result is an explicit access denial — the viewer is not a member, or there is no
 * such organization.
 */
export interface OrganizationSurfaceContext extends OrganizationChatAccess {
  organization: OrganizationSurfaceOrganization
  viewer: OrganizationSurfaceViewer
  connectedAccountsAvailable: boolean
  /** Whether the organization has Meetings and the viewer is not Search-only. */
  meetingsAvailable: boolean
  /**
   * Whether importing from Glean has anything to show: an admin has ever set it up, also once it is
   * turned off, and Sim Search is still on, without which every request of it is refused.
   */
  gleanImportAvailable: boolean
  settingsFeatures: OrganizationSettingsFeatures
  deployment: DeploymentShape
}

/** Whether a permission group lets its member connect accounts and use them through Search. */
export function canConnectSearchIntegrations(config: PermissionGroupConfig | null): boolean {
  return (
    !capabilityDeniedBy('integrations.manage', config) &&
    !capabilityDeniedBy('knowledge.use', config)
  )
}

/**
 * Resolves the surface context from membership in the organization named by the
 * route. Session active-organization state is intentionally not consulted: it
 * describes the viewer's account, not the organization being viewed.
 */
async function resolveOrganizationSurfaceContext(
  organizationId: string,
  userId: string
): Promise<OrganizationSurfaceContext | null> {
  const access = await getOrganizationSettingsAccess(organizationId, userId)
  if (!access.isMember || access.role === null) return null

  const [row] = await db
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      logo: organization.logo,
      memberWorkspacesEnabled: organization.memberWorkspacesEnabled,
    })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  if (!row) return null

  const deployment = resolveServerDeploymentShape()
  const [
    config,
    [{ memberCount }],
    connectedAccountsAvailable,
    meetingsAvailable,
    gleanImportSetUp,
    searchAccess,
    hasEnterprisePlan,
    governanceActive,
    memberWorkspacePresence,
  ] = await Promise.all([
    getUserPermissionConfigForOrganization(organizationId, userId),
    db
      .select({ memberCount: count() })
      .from(member)
      .where(eq(member.organizationId, organizationId)),
    isScopedCredentialGroupsAvailable({ kind: 'organization', organizationId }),
    isSearchOnlySeat(access.seatClass) ? false : isMeetingsEnabled(organizationId),
    isGleanImportSetUp(organizationId),
    resolveKnowledgeAccessAvailability({ organizationId }),
    (deployment.hosted || deployment.billingEnabled) && access.isAdmin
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
    deployment.hosted && access.isAdmin
      ? isOrganizationPermissionRegimeActive(organizationId).catch(() => false)
      : Promise.resolve(false),
    access.isAdmin
      ? readOrganizationMemberWorkspacePresence(organizationId)
      : Promise.resolve({ any: false, active: false }),
  ])
  return {
    organization: {
      id: row.id,
      name: row.name,
      slug: row.slug,
      logo: row.logo ?? null,
      memberCount,
      hasMemberWorkspaces:
        access.isAdmin && (row.memberWorkspacesEnabled || memberWorkspacePresence.any),
      hasActiveMemberWorkspaces: memberWorkspacePresence.active,
    },
    viewer: {
      userId,
      role: access.role,
      isAdmin: access.isAdmin,
      canInviteMembers:
        access.isAdmin && !isInvitationsDisabled && !capabilityDeniedBy('invitations.send', config),
      canConnectSearchIntegrations: canConnectSearchIntegrations(config),
      canUseSearchMcp:
        !capabilityDeniedBy('oauth_apps.use', config) &&
        !capabilityDeniedBy('knowledge.use', config),
      canConnectPersonalCredentials: !capabilityDeniedBy('credentials.personal', config),
      allowedOAuthApps: config?.allowedOAuthApps ?? null,
      allowedKnowledgeConnectors: config?.allowedKnowledgeConnectors ?? null,
    },
    connectedAccountsAvailable,
    meetingsAvailable,
    gleanImportAvailable: gleanImportSetUp && searchAccess.memberScoped,
    ...projectOrganizationChatAccess({
      role: access.role,
      seatClass: access.seatClass,
      config,
      searchAccess,
    }),
    settingsFeatures: getOrganizationSettingsFeatures(
      hasEnterprisePlan,
      deployment,
      governanceActive
    ),
    deployment,
  }
}

/**
 * Request-memoized surface context for nested Server Components, so the layout and
 * any page under it share one membership lookup.
 */
export const getOrganizationSurfaceContext = cache(resolveOrganizationSurfaceContext)

/**
 * Picks the organization `/o` lands on: the session's active organization when the
 * viewer belongs to it, otherwise the one they joined first. `null` when the viewer
 * belongs to no organization at all.
 */
export async function resolveOrganizationLanding(
  userId: string,
  activeOrganizationId: string | null
): Promise<string | null> {
  const memberships = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId))
    .orderBy(asc(member.createdAt))
  if (memberships.length === 0) return null

  const isActiveMember =
    activeOrganizationId !== null &&
    memberships.some((row) => row.organizationId === activeOrganizationId)
  return isActiveMember ? activeOrganizationId : memberships[0].organizationId
}

/**
 * {@link resolveOrganizationLanding} for a session known only by its principal, reading the
 * active organization stored on the session, so an API call lands where a page load would.
 */
export async function resolveSessionOrganizationLanding({
  userId,
  sessionId,
}: SessionPrincipal): Promise<string | null> {
  const [row] = await db
    .select({ activeOrganizationId: session.activeOrganizationId })
    .from(session)
    .where(and(eq(session.id, sessionId), eq(session.userId, userId)))
    .limit(1)
  return resolveOrganizationLanding(userId, row?.activeOrganizationId ?? null)
}
