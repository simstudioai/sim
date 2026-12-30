import { db } from '@sim/db'
import { credential, credentialGroupEnrollment, member, user } from '@sim/db/schema'
import { and, eq, or, sql } from 'drizzle-orm'
import { requireActableMember } from '@/lib/internal/principals/standing'
import {
  findLinkedSlackAccounts,
  findSlackAccountOwners,
} from '@/lib/slack-search/application/identity'

export class SlackSearchIdentityError extends Error {
  constructor(
    readonly reason:
      | 'account_required'
      | 'verify_email'
      | 'membership_required'
      | 'identity_conflict'
      | 'slack_account_required' = 'account_required'
  ) {
    super(
      'Your Slack email must match one verified Sim account that belongs to this organization. Ask your administrator to check your account.'
    )
    this.name = 'SlackSearchIdentityError'
  }
}

interface SlackSearchSender {
  /** Whose Slack app delivered the message; anything but Sim's shared app is the customer's own. */
  appKind: 'custom' | 'shared' | null
  organizationId: string
  teamId: string
  slackUserId: string
  email: string
}

/**
 * The organization member behind a Slack account, who must still have a verified email and an
 * account that is neither banned nor suspended.
 */
export async function resolveSlackSearchMember(sender: SlackSearchSender): Promise<string> {
  const userId = await (sender.appKind === 'shared'
    ? resolveMemberByEmail(sender)
    : resolveMemberBySlackAccount(sender))
  await requireActableMember(userId, sender.organizationId, 'The person asking')
  return userId
}

/**
 * In a customer's own app a member is known only by the Slack account they connected to Sim; their
 * email then only tells them which setup step is missing.
 */
async function resolveMemberBySlackAccount(sender: SlackSearchSender): Promise<string> {
  const [userId, ...others] = await findSlackAccountOwners(
    sender.organizationId,
    sender.teamId,
    sender.slackUserId
  )
  if (others.length > 0) throw new SlackSearchIdentityError('identity_conflict')
  if (userId) {
    const [owner] = await db
      .select({ emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1)
    if (!owner?.emailVerified) throw new SlackSearchIdentityError('verify_email')
    return userId
  }
  await resolveMemberByEmail(sender)
  throw new SlackSearchIdentityError('slack_account_required')
}

/** Email matching never creates membership and refuses global email collisions or conflicting linked identities. */
async function resolveMemberByEmail({
  organizationId,
  teamId,
  slackUserId,
  email,
}: SlackSearchSender): Promise<string> {
  const users = await db
    .select({ id: user.id, emailVerified: user.emailVerified })
    .from(user)
    .where(sql`lower(btrim(${user.email})) = ${email}`)
    .limit(2)
  if (users.length > 1) throw new SlackSearchIdentityError('identity_conflict')
  if (users.length === 0) throw new SlackSearchIdentityError('account_required')
  if (!users[0].emailVerified) throw new SlackSearchIdentityError('verify_email')
  const userId = users[0].id
  const [membership] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .limit(1)
  if (!membership) throw new SlackSearchIdentityError('membership_required')
  const linked = await findLinkedSlackAccounts(
    organizationId,
    teamId,
    or(eq(credential.providerSubjectId, slackUserId), eq(credentialGroupEnrollment.userId, userId))
  )
  const own = linked.filter((row) => row.userId === userId)
  if (
    linked.some((row) => row.subjectId === slackUserId && row.userId !== userId) ||
    (own.length > 0 && !own.some((row) => row.subjectId === slackUserId))
  )
    throw new SlackSearchIdentityError('identity_conflict')
  return userId
}
