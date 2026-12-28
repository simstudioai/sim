import { readOrganizationRole } from '@/lib/core/application/organization-role'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * The organization member whose message to a deployed chat started the run. Membership is read on
 * every call: a paused run can continue long after its visitor left the organization.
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
  return visitorUserId
}
