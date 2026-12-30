import { db } from '@sim/db'
import { user } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { getActivelyBannedUserIds } from '@/lib/auth/ban'
import { readOrganizationRole } from '@/lib/core/application/organization-role'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * Refuses to act as someone a run names from outside Sim's own sign-in (the person asking a Slack
 * bot, or chatting in a deployed chat) unless they are still a member of the organization, with a
 * verified email, and an account that is neither banned nor suspended. Read on every call: a paused
 * run can continue long after its person lost any of them. `who` opens each refusal.
 */
export async function requireActableMember(
  userId: string,
  organizationId: string,
  who: string
): Promise<void> {
  const [role, [verified], blocked] = await Promise.all([
    readOrganizationRole(userId, organizationId),
    db
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.id, userId), eq(user.emailVerified, true)))
      .limit(1),
    getActivelyBannedUserIds([userId]),
  ])
  if (!role)
    throw new OrchestrationError(
      'forbidden',
      `${who} is not a member of the organization this workflow belongs to, so Sim cannot act as them.`
    )
  if (!verified)
    throw new OrchestrationError(
      'forbidden',
      `${who} no longer has a verified email, so Sim cannot act as them.`
    )
  if (blocked.length > 0)
    throw new OrchestrationError(
      'forbidden',
      `${who} is blocked or suspended, so Sim cannot act as them.`
    )
}
