import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { isActingCopilotPrincipal } from '@/lib/core/application/copilot-workspace-invocation'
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
 * actorless run — no group, hence no group gate.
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
 * Whether `principal` is the person `subjectUserId`, so that person's access grants count. A
 * principal with no person behind it (a schedule, webhook, workspace API key, public chat or
 * organization API key) never holds grants, whoever it is billed to or runs as. A Copilot principal
 * holds them only when it was minted for a turn whose user is the person acting; any other
 * Copilot principal, including an expired or serialized one, holds none.
 */
export function principalHoldsGrants(
  principal: Principal | undefined,
  subjectUserId: string
): boolean {
  if (!principal || resolvePrincipalSubjectUserId(principal) !== subjectUserId) return false
  return 'serviceId' in principal && principal.serviceId === 'copilot'
    ? isActingCopilotPrincipal(principal)
    : true
}

/**
 * Whether a run's gate subject's access grants count: only when the subject is the person acting,
 * because a trigger declared its acting person or the run's principal is that person. Any other
 * run's subject stands in for nobody's choice: preprocessing falls back to the workspace's billed
 * account when a schedule, webhook or workspace API key starts a run, and a public chat runs as
 * its deployer under the chat's system principal. Those resolve the group alone, as they did
 * before grants existed, so a grant to the billed account or the deployer never reaches them.
 *
 * Without a run there is no default: the caller says whether its subject holds grants, from its
 * own principal ({@link principalHoldsGrants}), and leaving it unsaid counts none.
 *
 * Grants are read when a run first resolves its config and kept for the run, so a grant that ends
 * mid-run keeps applying until the run ends, as a group change does.
 */
export function governedSubjectHoldsGrants(
  subjectUserId: string,
  ctx: ExecutionContext | undefined,
  grantsWithoutRun = false
): boolean {
  if (!ctx) return grantsWithoutRun
  if (typeof ctx.metadata?.capabilityGovernedUserId === 'string') return true
  return principalHoldsGrants(ctx.principal, subjectUserId)
}
