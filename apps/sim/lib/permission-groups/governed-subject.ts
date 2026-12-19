import { resolvePrincipalSubjectUserId } from '@sim/auth/principal'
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
 * Whether the gate subject's access grants count: only when the subject is the person acting.
 *
 * Without a run, the gate is about the person making the request. A run counts them when a
 * trigger declared its acting person, or when its principal's person is the subject. Any other
 * run's subject stands in for nobody's choice: preprocessing falls back to the workspace's billed
 * account when a schedule, webhook or workspace API key starts a run, and a public chat runs as
 * its deployer under the chat's system principal. Those resolve the group alone, as they did
 * before grants existed, so a grant to the billed account or the deployer never reaches them.
 */
export function governedSubjectHoldsGrants(
  subjectUserId: string,
  ctx: ExecutionContext | undefined
): boolean {
  if (!ctx) return true
  if (typeof ctx.metadata?.capabilityGovernedUserId === 'string') return true
  return Boolean(ctx.principal && resolvePrincipalSubjectUserId(ctx.principal) === subjectUserId)
}
