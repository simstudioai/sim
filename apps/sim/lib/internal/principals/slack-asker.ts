import type { ExternalUserSubject } from '@sim/auth/principal'
import { db } from '@sim/db'
import { credential, credentialGroupEnrollment, member } from '@sim/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { confirmSlackDirectAsk, type SlackDirectAskResult } from '@/lib/internal/slack/direct-ask'
import { findLinkedSlackAccounts } from '@/lib/knowledge/application/slack-search/identity'
import { organizationRoutes } from '@/lib/navigation/paths'
import { getSlackBotCredential } from '@/lib/oauth/credential-service'
import type { SlackAsk } from '@/executor/types'

const REFUSALS: Record<Exclude<SlackDirectAskResult, 'confirmed' | 'unavailable'>, string> = {
  not_a_direct_ask:
    'This acts as the person asking, and nobody asked the bot directly. Mention the bot or send it a direct message.',
  missing_scope:
    'The Slack bot cannot read the message that started this run. Give it permission to read message history in this kind of conversation, then reinstall it.',
  bot_disconnected: 'Slack no longer accepts this bot’s connection. Reconnect the bot in Sim.',
  other_workspace:
    'The person asking is not in the Slack workspace where the bot is installed, so Sim cannot act as them.',
  not_confirmed: 'Slack did not confirm who sent the message that started this run.',
}

/** Confirmed asks, kept for as long as their run holds them, so one run asks Slack once. */
const confirmedAsks = new WeakSet<SlackAsk>()

async function requireConfirmedAsk(
  subject: ExternalUserSubject,
  ask: SlackAsk | undefined,
  workspaceId: string
): Promise<void> {
  const bot = ask && (await getSlackBotCredential(ask.credentialId))
  if (!ask || bot?.workspaceId !== workspaceId)
    throw new OrchestrationError(
      'forbidden',
      'This acts as the person asking, which needs a message to your own Slack bot, connected to this workspace.'
    )
  if (confirmedAsks.has(ask)) return
  const result = await confirmSlackDirectAsk(bot.botToken, subject, ask)
  if (result === 'unavailable')
    throw new OrchestrationError(
      'unavailable',
      'Slack could not be reached to confirm who is asking, so Sim did not act as them. Try again shortly.'
    )
  if (result !== 'confirmed') throw new OrchestrationError('forbidden', REFUSALS[result])
  confirmedAsks.add(ask)
}

/**
 * The organization member who asked a customer's Slack bot something. They are known by the Slack
 * account they connected to Sim themselves, never by email: whoever runs a Slack workspace can give
 * its members any address.
 */
export async function requireSlackAskerUserId(
  subject: ExternalUserSubject,
  ask: SlackAsk | undefined,
  { workspaceId, organizationId }: { workspaceId: string; organizationId: string }
): Promise<string> {
  await requireConfirmedAsk(subject, ask, workspaceId)
  const accounts = await findLinkedSlackAccounts(
    organizationId,
    subject.tenantId,
    and(
      eq(credential.providerSubjectId, subject.subjectId),
      inArray(
        credentialGroupEnrollment.userId,
        db
          .select({ userId: member.userId })
          .from(member)
          .where(eq(member.organizationId, organizationId))
      )
    )
  )
  const people = new Set(accounts.map(({ userId }) => userId))
  const [userId] = people
  if (!userId) {
    const url = new URL(organizationRoutes(organizationId).integrations, getBaseUrl()).href
    throw new OrchestrationError(
      'forbidden',
      `The person asking has not connected their Slack account to Sim, so Sim cannot act as them. They can connect it at ${url}, then ask again.`
    )
  }
  if (people.size > 1)
    throw new OrchestrationError(
      'forbidden',
      'This Slack account is connected to more than one Sim account, so Sim cannot tell who is asking.'
    )
  return userId
}
