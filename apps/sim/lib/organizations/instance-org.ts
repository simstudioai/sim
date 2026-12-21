/**
 * Instance-tier organization: one organization that every user on a deployment
 * belongs to.
 *
 * Org-scoped enterprise features — PII redaction, permission groups, data
 * drains, audit scoping — resolve their settings from a
 * workspace's `organizationId`. A deployment where everyone works in personal
 * workspaces has no organization for those features to read, so enabling them
 * appears to do nothing. Setting `INSTANCE_ORG_NAME` turns on this mode: the
 * organization is provisioned on first use, every new user joins it, and their
 * workspaces are created org-owned.
 *
 * Only meaningful without billing. With billing on, organizations are created
 * and paid for through the normal subscription flow, so this module stays
 * inert.
 */

import { db } from '@sim/db'
import { member, organization, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { slugify } from '@sim/utils/string'
import { eq, sql } from 'drizzle-orm'
import {
  createOrganizationWithOwnerTx,
  validateOrganizationSlugOrThrow,
} from '@/lib/billing/organizations/create-organization'
import type { AddMemberParams, EnsureMemberResult } from '@/lib/billing/organizations/membership'
import { env } from '@/lib/core/config/env'
import { isBillingEnabled } from '@/lib/core/config/env-flags'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import type { DbOrTx } from '@/lib/db/types'
import { hasPostponedJoin, recordPostponedJoin } from '@/lib/organizations/postponed-join'

const logger = createLogger('InstanceOrganization')

/** Bounds the wait for a concurrent provisioning attempt on another replica. */
const INSTANCE_ORG_LOCK_TIMEOUT_MS = 10_000

interface InstanceOrganizationConfig {
  name: string
  slug: string
  ownerEmail: string | null
}

/**
 * Reads instance-org configuration from the environment, or `null` when the
 * mode is off.
 *
 * Returns `null` when billing is enabled: paid organizations own their own
 * lifecycle, and silently folding every signup into one org would break
 * per-organization billing.
 */
export function getInstanceOrganizationConfig(): InstanceOrganizationConfig | null {
  if (isBillingEnabled) return null

  const name = env.INSTANCE_ORG_NAME?.trim()
  if (!name) return null

  const slug = env.INSTANCE_ORG_SLUG?.trim() || slugify(name)
  if (!slug) {
    logger.error('INSTANCE_ORG_NAME does not yield a usable slug; set INSTANCE_ORG_SLUG', { name })
    return null
  }

  try {
    validateOrganizationSlugOrThrow(slug)
  } catch {
    logger.error(
      'Instance organization slug is invalid. Use lowercase letters, numbers, "-", and "_".',
      { slug }
    )
    return null
  }

  return { name, slug, ownerEmail: env.INSTANCE_ORG_OWNER_EMAIL?.trim() || null }
}

/** Whether this deployment runs in instance-organization mode. */
export function isInstanceOrganizationMode(): boolean {
  return getInstanceOrganizationConfig() !== null
}

/**
 * Returns the instance organization's id without creating it, or `null` when
 * the mode is off or provisioning has not run yet.
 *
 * Deliberately uncached. Caching the id per process looks free — it never
 * changes while the organization exists — but it goes stale the moment the
 * organization is deleted (the Admin API allows this), and every later signup
 * then tries to join an id that no longer resolves. Clearing the cache from the
 * delete handler would only fix the replica that served the request, leaving
 * every other replica broken until restart. The read is one lookup on a table
 * that holds a single row in this mode, and it only runs on the signup path, so
 * there is nothing worth caching against that failure mode.
 */
export async function getInstanceOrganizationId(): Promise<string | null> {
  const config = getInstanceOrganizationConfig()
  if (!config) return null

  const resolved = await resolveInstanceOrganizationBySlug(db, config.slug)
  return resolved.status === 'found' ? resolved.organizationId : null
}

/**
 * Resolves the single organization holding this slug.
 *
 * Matching on slug is deliberate — it is what lets the mode adopt an
 * organization that already exists, such as one the consolidate script created
 * before `INSTANCE_ORG_NAME` was set. But `organization.slug` carries no unique
 * constraint, so duplicates are possible, and taking the first of several would
 * be worse than wrong: the choice is unordered, so two replicas could resolve
 * different organizations and split new signups between them.
 *
 * Refuses instead. Instance-organization mode stays off until the operator
 * renames the duplicate or pins `INSTANCE_ORG_SLUG` at the one they mean, which
 * is recoverable — silently sorting users into two organizations is not.
 */
type SlugResolution =
  { status: 'found'; organizationId: string } | { status: 'none' } | { status: 'ambiguous' }

async function resolveInstanceOrganizationBySlug(
  executor: DbOrTx,
  slug: string
): Promise<SlugResolution> {
  const rows = await executor
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.slug, slug))
    .limit(2)

  if (rows.length > 1) {
    logger.error(
      'Refusing to resolve the instance organization: more than one organization uses this slug. Rename the duplicate or set INSTANCE_ORG_SLUG to the intended one.',
      { slug }
    )
    return { status: 'ambiguous' }
  }

  return rows[0] ? { status: 'found', organizationId: rows[0].id } : { status: 'none' }
}

/**
 * Picks the user who will own the instance organization.
 *
 * `INSTANCE_ORG_OWNER_EMAIL` wins when it names an existing user. Otherwise the
 * user who triggered provisioning takes ownership, which on a fresh deployment
 * is whoever signs up first. Ownership can be moved later through
 * `POST /api/v1/admin/organizations/[id]/transfer-ownership`.
 */
async function resolveOwnerUserId(
  config: InstanceOrganizationConfig,
  fallbackUserId: string
): Promise<string> {
  if (!config.ownerEmail) return fallbackUserId

  const [owner] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, config.ownerEmail))
    .limit(1)

  if (owner) return owner.id

  logger.warn(
    'INSTANCE_ORG_OWNER_EMAIL does not match any user yet; assigning ownership to the provisioning user instead',
    { ownerEmail: config.ownerEmail }
  )
  return fallbackUserId
}

/**
 * Returns the instance organization, creating it if this is the first call.
 *
 * Idempotent and safe to call concurrently: creation runs under a
 * transaction-scoped advisory lock keyed on the slug, and the row is re-checked
 * after the lock is held, so two replicas racing on the first signup produce
 * one organization rather than two or a unique-violation crash.
 *
 * Returns `null` when the mode is off, or when provisioning failed — callers
 * treat that as "no instance org" and carry on rather than failing the signup
 * that triggered it.
 */
export async function ensureInstanceOrganization(
  provisioningUserId: string
): Promise<string | null> {
  const config = getInstanceOrganizationConfig()
  if (!config) return null

  const existing = await getInstanceOrganizationId()
  if (existing) return existing

  try {
    const ownerUserId = await resolveOwnerUserId(config, provisioningUserId)

    /**
     * The re-check and the insert share one transaction so the advisory lock
     * covers both. `pg_advisory_xact_lock` releases at commit, so checking in
     * one transaction and creating in the next would leave a window where two
     * replicas each see no organization and each create one — and
     * `organization.slug` has no unique constraint to catch the duplicate.
     */
    const organizationId = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('lock_timeout', ${`${INSTANCE_ORG_LOCK_TIMEOUT_MS}ms`}, true)`
      )
      await acquireAdvisoryXactLock(
        tx,
        'instance_organization',
        `instance-organization:${config.slug}`
      )

      const resolved = await resolveInstanceOrganizationBySlug(tx, config.slug)
      if (resolved.status === 'found') return resolved.organizationId
      /**
       * Never create while the slug is ambiguous — that would add a third row
       * to a set the operator already has to untangle.
       */
      if (resolved.status === 'ambiguous') return null

      /**
       * The owner must not already belong to another organization — a user can
       * hold only one membership, so provisioning would fail on the member
       * insert. Surface it as a configuration problem instead.
       */
      const [ownerMembership] = await tx
        .select({ organizationId: member.organizationId })
        .from(member)
        .where(eq(member.userId, ownerUserId))
        .limit(1)

      if (ownerMembership) {
        logger.error(
          'Cannot provision the instance organization: its owner already belongs to another organization. Move them out, or point INSTANCE_ORG_SLUG at that organization.',
          { ownerUserId, existingOrganizationId: ownerMembership.organizationId, slug: config.slug }
        )
        return null
      }

      const created = await createOrganizationWithOwnerTx(tx, {
        ownerUserId,
        name: config.name,
        slug: config.slug,
        metadata: { instanceOrganization: true },
      })

      logger.info('Provisioned the instance organization', {
        organizationId: created.organizationId,
        slug: config.slug,
        ownerUserId,
      })
      return created.organizationId
    })

    return organizationId
  } catch (error) {
    /**
     * A slug collision means a concurrent replica won the race between our
     * lock release and insert; re-read rather than treating it as a failure.
     */
    const resolved = await getInstanceOrganizationId().catch(() => null)
    if (resolved) return resolved

    logger.error('Failed to provision the instance organization', {
      slug: config.slug,
      error: getErrorMessage(error),
    })
    return null
  }
}

/**
 * Adds a user to the instance organization, provisioning it if needed.
 *
 * Called from the signup hook, so it never throws: a deployment must not become
 * unable to register users because organization setup hit a problem. A user who
 * misses the join keeps working in a personal workspace and can be picked up
 * later by `apps/sim/scripts/consolidate-users-into-organization.ts`.
 *
 * No-ops when the mode is off or the user is already a member — which is the
 * case for the owner, whose membership is written during provisioning.
 *
 * The membership module is imported lazily to keep the organization and billing
 * graph out of the auth module's load path.
 *
 * With `onlyIfPostponed`, joins only an account whose postponed join is still recorded.
 */
export async function joinInstanceOrganization(
  userId: string,
  { onlyIfPostponed = false }: { onlyIfPostponed?: boolean } = {}
): Promise<void> {
  if (!isInstanceOrganizationMode()) return

  try {
    const organizationId = await ensureInstanceOrganization(userId)
    if (!organizationId) return

    const { ensureUserInOrganization } = await import('@/lib/billing/organizations/membership')
    const membership = {
      userId,
      organizationId,
      role: 'member',
      skipBillingLogic: true,
      skipSeatValidation: true,
    } as const
    const result = onlyIfPostponed
      ? await addMemberIfStillPostponed(membership)
      : await ensureUserInOrganization(membership)
    if (!result) return

    if (!result.success) {
      logger.error('Failed to add user to the instance organization', {
        userId,
        organizationId,
        reason: result.error,
      })
      return
    }

    if (!result.alreadyMember) {
      logger.info('Added user to the instance organization', { userId, organizationId })
    }
  } catch (error) {
    logger.error('Failed to add user to the instance organization', {
      userId,
      error: getErrorMessage(error),
    })
  }
}

/**
 * Adds the member only while the postponed join is still recorded, or returns `null`. The record is
 * read under the locks that adding and removing a member take, so when another sign-in has already
 * joined the account, it is not added again, even if it has been removed since.
 */
async function addMemberIfStillPostponed(
  params: AddMemberParams
): Promise<EnsureMemberResult | null> {
  const { userId, organizationId } = params
  const [
    { acquireOrganizationUserMutationLocks, ensureUserInOrganizationTx },
    { applySessionPolicyToNewMember },
  ] = await Promise.all([
    import('@/lib/billing/organizations/membership'),
    import('@/lib/auth/session-policy'),
  ])

  const result = await db.transaction(async (tx) => {
    await acquireOrganizationUserMutationLocks(tx, { userId, organizationIds: [organizationId] })
    if (!(await hasPostponedJoin(tx, userId))) return null
    return ensureUserInOrganizationTx(tx, params)
  })
  if (result?.success && !result.alreadyMember) {
    await applySessionPolicyToNewMember(userId, organizationId)
  }
  return result
}

/**
 * Remembers that a new account joins the instance organization once it signs in, for an account
 * that has not verified its email yet. Kept as a record rather than worked out at sign-in, where a
 * member who was removed looks the same as one who never joined. Like
 * {@link joinInstanceOrganization}, it never throws.
 */
export async function postponeInstanceOrganizationJoin(userId: string): Promise<void> {
  if (!isInstanceOrganizationMode()) return

  try {
    await recordPostponedJoin(db, userId)
  } catch (error) {
    logger.error('Failed to postpone joining the instance organization', {
      userId,
      error: getErrorMessage(error),
    })
  }
}

/**
 * Joins an account whose join was postponed, as it signs in. Writing the membership clears the
 * record, so a join that fails is tried again at the next sign-in. Like
 * {@link joinInstanceOrganization}, it never throws. The record is read in a transaction of its own,
 * a savepoint when the sign-in already runs in one, so a failed read leaves the sign-in's usable.
 */
export async function finishPostponedInstanceOrganizationJoin(
  userId: string,
  executor: DbOrTx
): Promise<void> {
  if (!isInstanceOrganizationMode()) return

  try {
    const isPostponed = await executor.transaction((tx) => hasPostponedJoin(tx, userId))
    if (!isPostponed) return
  } catch (error) {
    logger.error('Failed to read a postponed join of the instance organization', {
      userId,
      error: getErrorMessage(error),
    })
    return
  }
  await joinInstanceOrganization(userId, { onlyIfPostponed: true })
}
