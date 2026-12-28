import { db } from '@sim/db'
import { user } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { getActivelyBannedUserIds } from '@/lib/auth/ban'
import { readOrganizationRole } from '@/lib/core/application/organization-role'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * The organization member whose message to a deployed chat started the run. Membership, the
 * verified email SSO access asked for, and account standing are read on every call: a paused run
 * can continue long after its visitor lost one of them.
 */
export async function requireChatVisitorUserId(
  visitorUserId: string | undefined,
  organizationId: string
): Promise<string> {
  if (!visitorUserId)
    throw new OrchestrationError(
      'forbidden',
      'This acts as the person chatting, and this chat does not know who that is. It works only in chats with SSO access, for visitors signed in to Sim with a verified email.'
    )
  if (!(await readOrganizationRole(visitorUserId, organizationId)))
    throw new OrchestrationError(
      'forbidden',
      'The person chatting is not a member of the organization this workflow belongs to, so Sim cannot act as them.'
    )
  const [verified] = await db
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.id, visitorUserId), eq(user.emailVerified, true)))
    .limit(1)
  if (!verified)
    throw new OrchestrationError(
      'forbidden',
      'The person chatting no longer has a verified email, so Sim cannot act as them.'
    )
  if ((await getActivelyBannedUserIds([visitorUserId])).length > 0)
    throw new OrchestrationError(
      'forbidden',
      'The account of the person chatting is blocked or suspended, so Sim cannot act as them.'
    )
  return visitorUserId
}
