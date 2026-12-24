import type { Principal } from '@sim/auth/principal'
import type { ExecutionContext } from '@/executor/types'

/**
 * The person a run's group gates are decided about.
 *
 * A run's actor and its gate subject are not the same id. `userId` is the
 * billing/rate actor and the credential subject, and for a trigger with no
 * acting person — a table cell dispatched by a workspace API key — it names the
 * workspace's billing owner. Gating on that bystander denies tools nobody meant
 * to deny and skips the denylist of whoever actually asked, so a trigger that
 * knows its acting person declares it on the run's metadata instead.
 *
 * `undefined` there means "not declared": the surface has always had exactly
 * one person, and the actor stays the subject. A declared `null` is the
 * actorless run: no person, so the workspace's group applies alone.
 */
export function governedSubjectUserId(
  actorUserId: string | undefined,
  ctx: ExecutionContext | undefined
): string | undefined {
  const declared = ctx?.metadata?.capabilityGovernedUserId
  if (declared === undefined) return actorUserId
  return declared ?? undefined
}

/**
 * Whether `principal` is the person `subjectUserId` acting for themselves, so that person's access
 * grants count, and an organization owner or admin is exempt from permission groups. The one
 * decision every grant-reading check makes:
 *
 * - A session, personal API key or OAuth token is its person.
 * - A Copilot principal counts only when it was minted for its subject's own turn
 *   (`userIsActing`), which a Chat task they scheduled is (`lib/mothership/jobs/dispatch.ts`), and
 *   never for a turn a workflow's schedule, webhook, workspace API key or public chat started under
 *   their identity.
 * - A workflow executor principal, workspace or organization, counts as its run's own gate decided
 *   (`ExecutorGovernedSubject` in `@sim/auth/principal`); one bound without that decision counts
 *   only when the principal that started its run does.
 * - A realtime principal is the person whose socket sent the edit, as their own request would be.
 * - Anything else (a workspace API key, a system principal, an organization API key)
 *   stands in for nobody's choice and holds none.
 */
export function principalHoldsGrants(
  principal: Principal | undefined,
  subjectUserId: string
): boolean {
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
          : principalHoldsGrants(principal.delegationContext?.principal, subjectUserId)
      }
      if (principal.serviceId === 'realtime') return principal.subjectUserId === subjectUserId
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

/**
 * Whether a run's gate subject's access grants, and an owner's or admin's exemption, count: only
 * when the subject is the person acting, because the trigger that declared its subject recorded it
 * as that person's own request (`capabilityGovernedHoldsGrants`), or the run's principal is that
 * person. Any other run's subject stands in for nobody's choice: preprocessing falls back to the
 * workspace's billed account when a schedule, webhook or workspace API key starts a run, and a
 * public chat runs as its deployer under the chat's system principal. Those resolve the group
 * alone, as they did before grants existed, so a grant to the billed account or the deployer never
 * reaches them.
 *
 * Without a run the caller says whether its subject holds grants, from its own principal
 * ({@link principalHoldsGrants}).
 *
 * Grants are read when a run first resolves its config and kept for the run, so a grant that ends
 * mid-run keeps applying until the run ends, as a group change does.
 */
export function governedSubjectHoldsGrants(
  subjectUserId: string,
  ctx: ExecutionContext | undefined,
  grantsWithoutRun: boolean
): boolean {
  if (!ctx) return grantsWithoutRun
  if (typeof ctx.metadata?.capabilityGovernedUserId === 'string')
    return ctx.metadata.capabilityGovernedHoldsGrants === true
  return principalHoldsGrants(ctx.principal, subjectUserId)
}
