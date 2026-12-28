import { getActivelyBannedUserIds } from '@/lib/auth/ban'
import { readOrganizationRole } from '@/lib/core/application/organization-role'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * The organization member whose message to a deployed chat started the run. Membership and account
 * standing are read on every call: a paused run can continue long after its visitor left the
 * organization or was suspended, which ends their sessions but keeps their membership.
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
  if ((await getActivelyBannedUserIds([visitorUserId])).length > 0)
    throw new OrchestrationError(
      'forbidden',
      'The account of the person chatting is blocked or suspended, so Sim cannot act as them.'
    )
  return visitorUserId
}
