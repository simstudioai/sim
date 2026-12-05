import { db } from '@sim/db'
import { member, teamSponsorship } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { getPaidContinuationContext } from '@/lib/billing/paid-continuation/records'
import { resolveSponsoredContext } from '@/lib/billing/sponsorships/context'
import type { DbOrTx } from '@/lib/db/types'

/** Reads current org access without mutating lifecycle state or caching an expiry deadline. */
export async function getSponsoredContext(organizationId: string, executor: DbOrTx = db) {
  const [sponsorship] = await executor
    .select()
    .from(teamSponsorship)
    .where(eq(teamSponsorship.organizationId, organizationId))
    .limit(1)
  return resolveSponsoredContext({
    organizationId,
    sponsorship: sponsorship ?? null,
    now: new Date(),
  })
}

/** Resolves only the requested org, never the actor's personal subscription. */
export async function getEffectiveOrganizationAccess(
  organizationId: string,
  executor: DbOrTx = db,
  now = new Date()
) {
  const [sponsorship] = await executor
    .select()
    .from(teamSponsorship)
    .where(eq(teamSponsorship.organizationId, organizationId))
    .limit(1)
  if (!sponsorship) return { kind: 'unaffected' as const }
  const paid = await getPaidContinuationContext(organizationId, executor, now)
  if (paid.kind === 'paid') return paid
  return resolveSponsoredContext({ organizationId, sponsorship, now })
}

/** Current commercial admission, independent of credits, cached usage and reservation replay. */
export async function readSponsorshipAdmission(organizationId: string | null, actorUserId: string) {
  if (!organizationId) return { allowed: true as const }
  const context = await getEffectiveOrganizationAccess(organizationId)
  if (context.kind === 'unavailable') {
    const [membership] = await db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, actorUserId)))
      .limit(1)
    const owner = membership?.role === 'owner'
    const usageUpgrade = {
      reason: context.reason,
      action: owner
        ? ('manage_organization_billing' as const)
        : ('contact_organization_owner' as const),
      organizationId,
      message: owner
        ? 'Sponsorship is unavailable for this organization. Manage organization billing or contact the sponsorship operator to restore access. Usage credit alone does not restore sponsorship.'
        : 'Sponsorship is unavailable for this organization. Contact its owner to restore access. Your personal billing and saved work are unchanged.',
    }
    return { allowed: false as const, code: 'SPONSORSHIP_UNAVAILABLE' as const, usageUpgrade }
  }
  return {
    allowed: true as const,
    ...(context.kind === 'sponsored'
      ? {
          sponsorship: {
            organizationId,
            sponsorshipId: context.sponsorshipId,
            revision: context.revision,
            validUntil: context.validUntil.toISOString(),
          },
        }
      : {}),
  }
}
