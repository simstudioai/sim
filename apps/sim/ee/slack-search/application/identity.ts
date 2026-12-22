import { db } from '@sim/db'
import { credential, credentialGroupEnrollment, member, user } from '@sim/db/schema'
import { and, eq, or, sql } from 'drizzle-orm'
import { findLinkedSlackAccounts } from '@/lib/slack-search/application/identity'

export class SlackSearchIdentityError extends Error {
  constructor(
    readonly reason:
      | 'account_required'
      | 'verify_email'
      | 'membership_required'
      | 'identity_conflict' = 'account_required'
  ) {
    super(
      'Your Slack email must match one verified Sim account that belongs to this organization. Ask your administrator to check your account.'
    )
    this.name = 'SlackSearchIdentityError'
  }
}

/** Email matching never creates membership and refuses global email collisions or conflicting linked identities. */
export async function resolveSlackSearchMember(
  organizationId: string,
  teamId: string,
  slackUserId: string,
  email: string
) {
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
