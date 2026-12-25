import {
  type Principal,
  requirePrincipalSubjectUserId,
  resolvePrincipalSubjectUserId,
} from '@sim/auth/principal'
import type { ExecutionContext } from '@/executor/types'

declare const actingSubject: unique symbol

/**
 * Who a permission check is about, and whether they are the one acting. Every group gate takes this
 * one value. Someone's access grants count only while `isActing`; anyone else is held to the group
 * alone, as is `userId: null`, which names no person.
 *
 * Only the constructors in this module make one, so each caller names where its answer came from:
 *
 * - {@link callerSubject}, {@link requireCallerSubject}, {@link principalSubject}: the caller's
 *   principal. The default choice.
 * - {@link authenticatedPerson}: a person this code authenticated where no principal exists.
 * - {@link runSubject}, {@link recordedSubject}, {@link turnSubject}: what a run, a saved job or a
 *   Chat turn recorded when it started.
 * - {@link standInPerson}: someone work is done for or billed to, who did not ask for it.
 * - {@link hypotheticalPerson}: a question about what someone could do, asked while they do nothing.
 * - {@link NO_PERSON}: nobody, such as a workspace API key or an anonymous call.
 */
export interface ActingSubject {
  readonly userId: string | null
  readonly isActing: boolean
  readonly [actingSubject]: true
}

/** An {@link ActingSubject} that names someone, whether or not they are acting. */
export interface PersonSubject extends ActingSubject {
  readonly userId: string
}

function person(userId: string, isActing: boolean): PersonSubject {
  return { userId, isActing } as PersonSubject
}

/** No person: the group applies alone. */
export const NO_PERSON = { userId: null, isActing: false } as ActingSubject & {
  readonly userId: null
}

/**
 * `userId`, authenticated by the calling code itself: a session on a page or route, an OAuth
 * consent, a token exchange, a room the realtime server joined them to, or a job continuing what
 * they asked for themselves. Where a principal exists, use {@link principalSubject}, which knows a
 * stand-in from the person.
 */
export function authenticatedPerson(userId: string): PersonSubject {
  return person(userId, true)
}

/** `userId`, named by work they did not ask for: who it belongs to or bills, never who acted. */
export function standInPerson(userId: string): PersonSubject {
  return person(userId, false)
}

/**
 * `userId`, asked about while they are not acting: whether to email them, or what an admin should
 * see them able to do. Their grants count, because the answer is what they could do. Never for
 * deciding whether work may proceed.
 */
export function hypotheticalPerson(userId: string): PersonSubject {
  return person(userId, true)
}

/** The subject a run or job recorded when it was started, from its stored fields. */
export function recordedSubject(record: {
  capabilityGovernedUserId?: string | null
  capabilityGovernedHoldsGrants?: boolean
}): ActingSubject {
  const { capabilityGovernedUserId: userId, capabilityGovernedHoldsGrants } = record
  return userId ? person(userId, capabilityGovernedHoldsGrants === true) : NO_PERSON
}

/** `subject` as the fields a run or job stores, for {@link recordedSubject} to read back. */
export function subjectRecord(subject: ActingSubject) {
  return {
    capabilityGovernedUserId: subject.userId,
    capabilityGovernedHoldsGrants: subject.isActing,
  }
}

/** The person a Chat turn runs as, acting only when the turn is their own request. */
export function turnSubject(turn: { userId: string; userIsActing?: boolean }): PersonSubject {
  return person(turn.userId, turn.userIsActing === true)
}

/** The user whose access grants apply to `subject`, or null when nobody's do. */
export function grantHolderId(subject: ActingSubject): string | null {
  return subject.isActing ? subject.userId : null
}

/**
 * Whether `principal` is the person `subjectUserId` acting for themselves:
 *
 * - A session, personal API key or OAuth token is its person.
 * - A Copilot principal counts only when it was minted for its subject's own turn
 *   (`userIsActing`), never for a turn a schedule, webhook, workspace API key or public chat
 *   started under their identity.
 * - A workflow executor principal, workspace or organization, counts as its run's own gate decided
 *   (`ExecutorGovernedSubject` in `@sim/auth/principal`); one bound without that decision counts
 *   only when the principal that started its run does.
 * - Anything else (a workspace API key, a system principal, realtime, an organization API key)
 *   stands in for nobody's choice and holds none.
 */
function isPrincipalActing(principal: Principal | undefined, subjectUserId: string): boolean {
  if (!principal) return false
  switch (principal.kind) {
    case 'session':
    case 'personal_api_key':
    case 'oauth_access_token':
      return principal.userId === subjectUserId
    case 'delegated':
    case 'resource_delegated':
    case 'organization_delegated': {
      if (principal.serviceId === 'executor') {
        const governed = principal.delegationContext?.governedSubject
        return governed
          ? governed.holdsGrants && governed.userId === subjectUserId
          : isPrincipalActing(principal.delegationContext?.principal, subjectUserId)
      }
      return (
        principal.serviceId === 'copilot' &&
        principal.userIsActing &&
        principal.subjectUserId === subjectUserId
      )
    }
    default:
      return false
  }
}

/** `userId` as `principal` stands to them: acting for themselves, or only standing in. */
export function principalSubject(principal: Principal | undefined, userId: string): PersonSubject {
  return person(userId, isPrincipalActing(principal, userId))
}

/** The person `principal` names, as {@link principalSubject}, or nobody for one that names none. */
export function callerSubject(principal: Principal): ActingSubject {
  const userId = resolvePrincipalSubjectUserId(principal)
  return userId ? principalSubject(principal, userId) : NO_PERSON
}

/** {@link callerSubject} for an operation that admits only principals naming a person. */
export function requireCallerSubject(principal: Principal): PersonSubject {
  return principalSubject(principal, requirePrincipalSubjectUserId(principal))
}

/**
 * Who a run's group gates are decided about, which is not always its actor. `actorUserId` is the
 * billing and credential subject, and for a trigger with no acting person (a table cell a workspace
 * API key dispatched) it names the workspace's billing owner. Such a trigger declares its person on
 * the run's metadata: `null` there is a run with no person, and an absent field means the actor is
 * the subject.
 *
 * The subject is acting only when the trigger that declared it recorded it as that person's own
 * request (`capabilityGovernedHoldsGrants`), or the run's principal is that person. Preprocessing
 * falls back to the workspace's billed account when a schedule, webhook or workspace API key starts
 * a run, and a public chat runs as its deployer under the chat's system principal, so those get the
 * group alone. Without a run, `actorUserId` is not known to be acting.
 *
 * Grants are read when a run first resolves its config and kept for the run, so a grant that ends
 * mid-run keeps applying until the run ends, as a group change does.
 */
export function runSubject(
  actorUserId: string | undefined,
  ctx: ExecutionContext | undefined
): ActingSubject {
  if (ctx?.metadata?.capabilityGovernedUserId !== undefined) return recordedSubject(ctx.metadata)
  return actorUserId ? principalSubject(ctx?.principal, actorUserId) : NO_PERSON
}
