import { db, isPrimaryPoolClient } from '@sim/db'
import { LRUCache } from 'lru-cache'
import { isOrganizationOnEnterprisePlan } from '@/lib/billing/core/subscription'
import {
  getWorkspaceOwnerSubscriptionAccess,
  type WorkspaceOwnerSubscriptionAccess,
} from '@/lib/billing/core/workspace-access'
import { isHosted } from '@/lib/core/config/env-flags'
import { isFeatureEnabled } from '@/lib/core/config/feature-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isCredentialGroupsAvailable } from '@/lib/credential-groups/availability'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import type { DbOrTx } from '@/lib/db/types'

/**
 * Who is asking. Members mode — creating, switching, syncing, and honouring
 * member tokens — is judged by the resource owner alone, because the member engine
 * has no person to speak for and every gate must agree with it. Retrieval
 * defaults for workspaces pass the signed-in user as well, so the flag's platform-admin
 * clause lets an admin try hybrid retrieval anywhere; an actorless caller
 * (a schedule, a cron, a workspace API key) passes none. Organization access
 * always uses the target organization alone, including retrieval.
 */
export interface KnowledgeMemberAccessContext {
  workspaceId?: string
  organizationId?: string
  userId?: string
  /** The workspace owner's plan, when the caller already holds it. */
  ownerBilling?: WorkspaceOwnerSubscriptionAccess
}

/**
 * Source mirroring and managed identities have independent gates. Mirrored
 * email and domain grants work without Connected accounts. Provider-subject
 * grants, including Confluence directory memberships with hidden emails,
 * also require managed identities to remain available.
 */
export interface KnowledgeAccessAvailability {
  /** Mirroring source ACLs and resolving their verified email and directory-group grants. */
  sourceMirrored: boolean
  /** Managed identities used by member sync and by subject-based source ACLs and groups. */
  memberScoped: boolean
}

/**
 * How long a resolved availability holds. A search resolves it three times over — the gate, the
 * defaults, the reader's scope — each a subscription and a billing read; one read per owner per
 * minute answers all of them, and a plan or flag change lands within the minute.
 */
const AVAILABILITY_TTL_MS = 60 * 1000

const availabilityCache = new LRUCache<
  string,
  KnowledgeAccessAvailability,
  KnowledgeMemberAccessContext
>({
  max: 10_000,
  ttl: AVAILABILITY_TTL_MS,
  fetchMethod: (_key, _stale, { context }) => readKnowledgeAccessAvailability(context),
})

export async function resolveKnowledgeAccessAvailability(
  context: KnowledgeMemberAccessContext
): Promise<KnowledgeAccessAvailability> {
  if (context.organizationId && context.workspaceId)
    throw new Error('Knowledge access requires one resource owner')
  /** A caller that brings its own billing snapshot is answered from that snapshot, uncached. */
  if (context.ownerBilling) return readKnowledgeAccessAvailability(context)
  /** An organization's answer depends on the organization alone; a workspace's on its viewer too. */
  const key = context.organizationId
    ? `${context.organizationId}||`
    : `|${context.workspaceId ?? ''}|${context.userId ?? ''}`
  const availability = await availabilityCache.fetch(key, { context })
  if (!availability) throw new Error('Knowledge access availability could not be resolved')
  return availability
}

/** Forgets every resolved availability, for tests and for a settings change that must land now. */
export function forgetKnowledgeAccessAvailability(): void {
  availabilityCache.clear()
}

const UNAVAILABLE: KnowledgeAccessAvailability = { sourceMirrored: false, memberScoped: false }

async function readKnowledgeAccessAvailability(
  context: KnowledgeMemberAccessContext
): Promise<KnowledgeAccessAvailability> {
  if (context.organizationId) return readOrganizationAccessAvailability(context.organizationId)
  if (
    !(await isFeatureEnabled('knowledge-member-access', {
      workspaceId: context.workspaceId,
      userId: context.userId,
    }))
  ) {
    return UNAVAILABLE
  }
  if (!context.workspaceId) throw new Error('Knowledge access requires a resource owner')
  const ownerBilling =
    context.ownerBilling ?? (await getWorkspaceOwnerSubscriptionAccess(context.workspaceId))

  /** Mirroring remains independent of the additional managed-identity feature gate. */
  const sourceMirrored = !isHosted || ownerBilling.isEnterprise
  return {
    sourceMirrored,
    memberScoped: await isCredentialGroupsAvailable({
      organizationId: ownerBilling.organizationId,
      ownerBilling,
    }),
  }
}

async function readOrganizationAccessAvailability(
  organizationId: string,
  executor: DbOrTx = db
): Promise<KnowledgeAccessAvailability> {
  if (!(await isFeatureEnabled('knowledge-member-access', { orgId: organizationId }))) {
    return UNAVAILABLE
  }
  const [enterprise, memberScoped] = await Promise.all([
    isHosted ? isOrganizationOnEnterprisePlan(organizationId, 'throw', executor) : true,
    isScopedCredentialGroupsAvailable({ kind: 'organization', organizationId }, executor),
  ])
  return { sourceMirrored: enterprise, memberScoped }
}

/**
 * Whether members mode is on for this resource owner: the `knowledge-member-access`
 * flag, and Credential Groups available to that owner, which members mode
 * enrolls people through. The members-mode gates — creating and switching
 * connectors, the member engine, the host context the UI reads —
 * check this; the reader's tokens come from `resolveKnowledgeAccessAvailability`
 * directly, which this is the `memberScoped` half of, so they can never
 * disagree. When it turns off, member-scoped documents are hidden on the next
 * read and members-mode connectors wait rather than change anything. Organization
 * Search is blocked; workspace search returns to the semantic-only default.
 * Nothing is deleted.
 */
export async function isKnowledgeMemberAccessAvailable(
  context: KnowledgeMemberAccessContext
): Promise<boolean> {
  return (await resolveKnowledgeAccessAvailability(context)).memberScoped
}

/**
 * Whether Organization Search is on for an organization: both owner-scoped rollout gates. Inside a
 * transaction, pass it as `executor`: the answer is then read on the transaction's connection and
 * skips the cache, since a cached answer could predate the transaction's writes and a read on the
 * pool would need a second connection while the transaction holds one.
 */
export async function isOrganizationSearchAvailable(
  organizationId: string,
  executor: DbOrTx = db
): Promise<boolean> {
  if (isPrimaryPoolClient(executor)) return isKnowledgeMemberAccessAvailable({ organizationId })
  return (await readOrganizationAccessAvailability(organizationId, executor)).memberScoped
}

/** Refuses Organization Search where {@link isOrganizationSearchAvailable} says it is off. */
export async function requireOrganizationSearchAvailable(organizationId: string): Promise<void> {
  if (await isOrganizationSearchAvailable(organizationId)) return
  throw new OrchestrationError('forbidden', 'Search is not enabled for this organization')
}

/** Refuses with the one message every source-mirroring gate uses when the feature is off. */
export async function requireSourceMirroredAccessAvailable(
  context: KnowledgeMemberAccessContext
): Promise<void> {
  if ((await resolveKnowledgeAccessAvailability(context)).sourceMirrored) return
  throw new OrchestrationError(
    'validation',
    `Administrator access is not available for this ${context.organizationId ? 'organization' : 'workspace'}`
  )
}

/** Refuses with the one message every members-mode gate uses when the feature is off for the resource owner. */
export async function requireKnowledgeMemberAccessAvailable(
  context: KnowledgeMemberAccessContext
): Promise<void> {
  if (await isKnowledgeMemberAccessAvailable(context)) return
  throw new OrchestrationError(
    'validation',
    `Per-member access is not available for this ${context.organizationId ? 'organization' : 'workspace'}`
  )
}
