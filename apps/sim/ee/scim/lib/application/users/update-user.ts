import { isDeepStrictEqual } from 'node:util'
import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import type { ScimUserAttributes } from '@sim/db/schema'
import { normalizeEmail } from '@sim/utils/string'
import type { ScimPatchOperation } from '@/lib/api/contracts/scim'
import { revokeUserOAuthGrants } from '@/lib/auth/oauth-access-token'
import { invalidateMembershipCache } from '@/lib/auth/security-policy'
import {
  acquireOrganizationUserMutationLocks,
  acquireOrgMembershipLock,
} from '@/lib/billing/organizations/membership'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import type { StoppedRun } from '@/lib/mothership/async-runs/repository'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'
import { suspendMemberTx, unsuspendMemberTx } from '@/lib/organizations/members/lifecycle'
import { revokeUserSessionsTx } from '@/lib/organizations/members/revocation'
import { markScimPeopleChanged } from '@/lib/people/sync/scim-changes'
import type { ScimAuditEntry } from '@/ee/scim/lib/application/audit'
import {
  defineAuthorizedScimUseCase,
  type ScimUseCaseArgs,
  type ScimUseCaseContext,
} from '@/ee/scim/lib/application/authorized-scim-use-case'
import { scimOperations } from '@/ee/scim/lib/application/operations'
import { scimTransaction } from '@/ee/scim/lib/db'
import { syncAccountIdentityTx } from '@/ee/scim/lib/identity/account-identity'
import { assertDomainOwned } from '@/ee/scim/lib/identity/resolve-user'
import { accountName, primaryEmail } from '@/ee/scim/lib/protocol/canonical'
import { notFound, ScimError } from '@/ee/scim/lib/protocol/errors'
import { toUserResource } from '@/ee/scim/lib/protocol/resources'
import { applyUserPatch, userAttributesEqual } from '@/ee/scim/lib/protocol/user-patch'
import {
  assertUserNameAvailable,
  findScimUserById,
  loadGroupsForScimUsers,
  type ScimUserRecord,
  toUserResourceRow,
  updateScimUser,
} from '@/ee/scim/lib/repository/users'

/**
 * The write half of the User resource.
 *
 * `PUT` and `PATCH` differ only in how they arrive at the next resource — one
 * carries it whole, the other as operations against the stored copy. They share
 * everything after that, so the two cannot drift on what an email change or a
 * deactivation actually does.
 */

interface UpdateOutcome {
  emailChanged: boolean
  deactivated: boolean
  reactivated: boolean
  /** The directory attributes that changed, by name: their values are personal data. */
  changedFields: string[]
}

/** An applied update and the runs its projection stopped, delivered once the write commits. */
interface AppliedUserUpdate {
  outcome: UpdateOutcome
  stoppedRuns: StoppedRun[]
}

/**
 * Applies a real change to one directory user. Runs under the organization lock held shared and
 * that person's user locks (see {@link loadUserForUpdate}), so a directory re-syncing many people
 * changes them side by side. Per change:
 *
 * - Attributes, name, `userName`: this person's rows only. `userName` and `externalId` are unique
 *   per connection; a concurrent update to another person racing for the same value loses on the
 *   unique index, rendered as the same `uniqueness` 409 as the pre-check.
 * - Email: the account's address is unique across Sim, arbitrated the same way. The owned-domain
 *   check reads organization state that only an exclusive holder writes.
 * - Deactivation: suspension refuses the owner, and the owner changes only under the exclusive
 *   lock, which this transaction's shared hold keeps out; run admission is ordered against the
 *   suspension by the user row, not the organization lock. Reactivation lifts only a directory
 *   suspension of this person.
 *
 * No projection: a user write changes none of its inputs. Grants follow group membership and
 * mappings, and deliberately not `active` (see `loadMappingRows`). Projection takes the
 * organization lock exclusively, which a shared holder must never ask for.
 */
async function applyUserUpdate(
  tx: DbTransaction,
  context: ScimUseCaseContext,
  current: ScimUserRecord,
  next: ScimUserAttributes
): Promise<AppliedUserUpdate> {
  const nextEmail = primaryEmail(next)
  const nextName = accountName(next)
  const emailChanged = accountEmailDiverged(current, next)
  const deactivated = current.active && !next.active
  const reactivated = !current.active && next.active

  if (next.userName !== current.userName) {
    await assertUserNameAvailable(tx, context.connection.id, next.userName, current.id)
  }

  if (emailChanged) {
    /**
     * A directory may only move an account to an address in a domain the
     * organization has proven it owns. Without that, a tenant could point
     * someone else's Sim account at a mailbox it controls and recover it.
     */
    await assertDomainOwned(tx, context.organizationId, nextEmail)
    await syncAccountIdentityTx(tx, {
      userId: current.userId,
      email: nextEmail,
      name: nextName,
    })

    /**
     * An address change ends the sessions and OAuth grants established under
     * the old one. Sessions go first: issuance references its session, so no
     * grant can be minted behind the sweep.
     */
    await revokeUserSessionsTx(tx, { userId: current.userId })
    await revokeUserOAuthGrants(current.userId, tx)
  } else if (nextName !== current.name) {
    await syncAccountIdentityTx(tx, { userId: current.userId, name: nextName })
  }

  let stoppedRuns: StoppedRun[] = []
  if (deactivated) {
    const suspension = await suspendMemberTx(tx, {
      userId: current.userId,
      organizationId: context.organizationId,
      source: 'scim',
      organizationLock: 'shared',
    })
    stoppedRuns = suspension.stoppedRuns
  } else if (reactivated) {
    await unsuspendMemberTx(tx, { userId: current.userId, source: 'scim' })
  }

  await updateScimUser(tx, {
    scimUserId: current.id,
    attributes: next,
    active: next.active,
  })

  /** Last: every directory write in the organization updates this one row and waits on it until commit. */
  await markScimPeopleChanged(tx, context.organizationId)

  return {
    outcome: {
      emailChanged,
      deactivated,
      reactivated,
      changedFields: changedAttributes(current.attributes, next),
    },
    stoppedRuns,
  }
}

function changedAttributes(before: ScimUserAttributes, after: ScimUserAttributes): string[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)])
  return [...names].filter((name) => {
    const key = name as keyof ScimUserAttributes
    return !isDeepStrictEqual(before[key], after[key])
  })
}

export interface UpdateScimUserResult {
  scimUserId: string
  userId: string
  outcome: UpdateOutcome | null
  resource: ReturnType<typeof toUserResource>
}

/**
 * Runs a user write in one transaction and delivers the runs it stopped once that commits.
 *
 * `plan` returns the next attributes, or null when the request changes nothing. Directories
 * re-send every user on every cycle, so an unchanged one takes only this person's membership
 * lock, never the organization's: that waits out a write to them already in flight, whose
 * result the request is then compared against, without queuing behind anyone else. It runs on
 * the main pool, so a burst of directory writes holding the directory pool's few connections
 * cannot turn these re-sends into retries. A change is planned again under the full locks.
 */
async function writeUser(
  context: ScimUseCaseContext,
  scimUserId: string,
  plan: (current: ScimUserRecord) => ScimUserAttributes | null
): Promise<UpdateScimUserResult> {
  const snapshot = await findScimUserById(db, context.connection.id, scimUserId)
  if (!snapshot) throw notFound('SCIM User not found')
  if (!plan(snapshot)) {
    const unchanged = await db.transaction(async (tx) => {
      await acquireOrgMembershipLock(tx, snapshot.userId, context.organizationId)
      const current = await findScimUserById(tx, context.connection.id, scimUserId)
      if (!current) throw notFound('SCIM User not found')
      if (plan(current)) return null
      return {
        scimUserId: current.id,
        userId: current.userId,
        outcome: null,
        resource: await renderUserResource(tx, current, context.baseUrl),
      }
    })
    if (unchanged) return unchanged
  }
  const { stoppedRuns, ...result } = await scimTransaction(async (tx) => {
    const current = await loadUserForUpdate(tx, context, snapshot)
    const next = plan(current)
    const applied = next ? await applyUserUpdate(tx, context, current, next) : null
    return {
      scimUserId: current.id,
      userId: current.userId,
      outcome: applied?.outcome ?? null,
      resource: await renderUpdated(tx, context.connection.id, current.id, context.baseUrl),
      stoppedRuns: applied?.stoppedRuns ?? [],
    }
  })
  deliverRunStops(stoppedRuns)
  return result
}

/**
 * Loads the stored resource under the organization and user advisory locks.
 *
 * The locks, not a row lock, serialize two concurrent PATCHes on one account:
 * the unlocked read names the user to lock, and the record is read again so the
 * patch is computed against the state the lock protects. A `FOR UPDATE` on the
 * `scim_user` row would invert the documented order against projection writers,
 * which take the advisory locks first and then touch rows referencing this one.
 */
async function loadUserForUpdate(
  tx: DbTransaction,
  context: ScimUseCaseContext,
  unlocked: ScimUserRecord
): Promise<ScimUserRecord> {
  await acquireOrganizationUserMutationLocks(tx, {
    userId: unlocked.userId,
    organizationIds: [context.organizationId],
    organizationLock: 'shared',
  })
  const current = await findScimUserById(tx, context.connection.id, unlocked.id)
  if (!current) throw notFound('SCIM User not found')
  return current
}

/**
 * Whether the account's address no longer matches what the directory asserts.
 *
 * The directory is the authority on a provisioned member's address. If the
 * person changed it in Sim, the next directory write — even one that repeats
 * the stored attributes — restores it, so what the directory sees and what the
 * account uses cannot stay apart.
 */
function accountEmailDiverged(current: ScimUserRecord, next: ScimUserAttributes): boolean {
  return normalizeEmail(primaryEmail(next)) !== normalizeEmail(current.email)
}

function accountIdentityDiverged(current: ScimUserRecord, next: ScimUserAttributes): boolean {
  return accountEmailDiverged(current, next) || accountName(next) !== current.name
}

/** Rendered inside the write transaction, so a concurrent delete cannot make a committed update unreadable. */
async function renderUpdated(
  tx: DbOrTx,
  connectionId: string,
  scimUserId: string,
  baseUrl: string
): Promise<ReturnType<typeof toUserResource>> {
  const record = await findScimUserById(tx, connectionId, scimUserId)
  if (!record) throw new ScimError(500, undefined, 'The updated user could not be read back')
  return renderUserResource(tx, record, baseUrl)
}

async function renderUserResource(
  executor: DbOrTx,
  record: ScimUserRecord,
  baseUrl: string
): Promise<ReturnType<typeof toUserResource>> {
  const groups = (await loadGroupsForScimUsers(executor, [record.id])).get(record.id) ?? []
  return toUserResource(toUserResourceRow(record, groups), baseUrl)
}

function auditEntries(result: UpdateScimUserResult): ScimAuditEntry[] | undefined {
  if (!result.outcome) return undefined
  const entries: ScimAuditEntry[] = [
    {
      action: AuditAction.SCIM_USER_UPDATED,
      resourceType: AuditResourceType.USER,
      resourceId: result.userId,
      metadata: {
        scimUserId: result.scimUserId,
        emailChanged: result.outcome.emailChanged,
        changedFields: result.outcome.changedFields,
      },
    },
  ]
  if (result.outcome.deactivated) {
    entries.push({
      action: AuditAction.SCIM_USER_DEACTIVATED,
      resourceType: AuditResourceType.USER,
      resourceId: result.userId,
      metadata: { scimUserId: result.scimUserId },
    })
  }
  if (result.outcome.reactivated) {
    entries.push({
      action: AuditAction.SCIM_USER_REACTIVATED,
      resourceType: AuditResourceType.USER,
      resourceId: result.userId,
      metadata: { scimUserId: result.scimUserId },
    })
  }
  return entries
}

function invalidateIfAccessChanged(result: UpdateScimUserResult): void {
  if (!result.outcome) return
  if (result.outcome.emailChanged || result.outcome.deactivated || result.outcome.reactivated) {
    invalidateMembershipCache(result.userId)
  }
}

export interface ReplaceScimUserInput {
  scimUserId: string
  attributes: ScimUserAttributes
}

export const replaceScimUser = defineAuthorizedScimUseCase({
  operation: scimOperations.updateUser,
  async execute({
    input,
    context,
  }: ScimUseCaseArgs<ReplaceScimUserInput>): Promise<UpdateScimUserResult> {
    return writeUser(context, input.scimUserId, (current) => {
      /**
       * A replace keeps attributes Sim does not model that the directory sent on
       * a previous write but omitted now, so a partial mapping does not erase
       * them.
       */
      const next: ScimUserAttributes = {
        ...input.attributes,
        ...(current.attributes.extra || input.attributes.extra
          ? { extra: { ...current.attributes.extra, ...input.attributes.extra } }
          : {}),
      }

      /**
       * Okta re-sends the whole resource on every cycle for every user. A PUT that
       * changes nothing must not write, audit, or re-project, or a 2,000-user
       * organization produces 2,000 spurious audit rows per sync.
       */
      return userAttributesEqual(current.attributes, next) &&
        !accountIdentityDiverged(current, next)
        ? null
        : next
    })
  },
  projectAudit: ({ result }) => auditEntries(result),
  afterSuccess: async ({ result }) => invalidateIfAccessChanged(result),
})

export interface PatchScimUserInput {
  scimUserId: string
  operations: readonly ScimPatchOperation[]
}

export const patchScimUser = defineAuthorizedScimUseCase({
  operation: scimOperations.updateUser,
  async execute({
    input,
    context,
  }: ScimUseCaseArgs<PatchScimUserInput>): Promise<UpdateScimUserResult> {
    return writeUser(context, input.scimUserId, (current) => {
      const { next, changed } = applyUserPatch(current.attributes, input.operations)

      /**
       * A patch that changes nothing is answered with the resource and no write.
       * Directories re-send unchanged attributes constantly on incremental
       * cycles, and treating each as a write would produce an audit row, a
       * projection pass, and a `lastModified` bump for a request that meant
       * nothing.
       */
      return changed || accountIdentityDiverged(current, next) ? next : null
    })
  },
  projectAudit: ({ result }) => auditEntries(result),
  afterSuccess: async ({ result }) => invalidateIfAccessChanged(result),
})
