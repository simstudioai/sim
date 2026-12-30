import { createLogger } from '@sim/logger'
import { postSlackMessage, requestSlackApi, slackOk } from '@/lib/internal/slack/client'
import { confirmSlackDirectAsk } from '@/lib/internal/slack/direct-ask'
import type { authorizeSlackSearchInstallation } from '@/ee/slack-search/application/authorization'
import { recordSlackSearchOutcome } from '@/ee/slack-search/application/repository'
import { slackSearchReply } from '@/ee/slack-search/lib/messages'
import { type SlackSearchJob, slackSearchThreadTimestamp } from '@/ee/slack-search/lib/types'

const logger = createLogger('SlackSearchSender')

type SlackSearchContext = NonNullable<Awaited<ReturnType<typeof authorizeSlackSearchInstallation>>>

/**
 * Whether the person a question names really sent it. Sim's shared app is signed with a secret only
 * Sim and Slack hold. A customer's own app is signed with one its creator holds too, so the message
 * is read back from Slack before the turn does anything for that person; a question that is not
 * confirmed is answered with why, never with results.
 */
export async function confirmSlackSearchSender(
  { installation, secret }: SlackSearchContext,
  job: SlackSearchJob,
  signal: AbortSignal
): Promise<boolean> {
  if (secret.appKind === 'shared') return true
  const { ask, channelId, userId } = job.message
  const result = ask
    ? await confirmSlackDirectAsk(
        secret.botToken,
        { tenantId: installation.teamId, subjectId: userId },
        ask,
        AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      )
    : 'not_confirmed'
  signal.throwIfAborted()
  if (result === 'confirmed') return true
  logger.warn('Slack Search question was not confirmed by Slack', {
    installationId: installation.id,
    result,
  })
  const text =
    result === 'missing_scope'
      ? 'I can’t read message history here, so I couldn’t confirm you sent this question. Ask an admin to reconnect this app in Sim under Settings → Sim Search in Slack, or send me the question as a direct message.'
      : 'I couldn’t confirm with Slack that you sent this question, so I didn’t answer it. Please send it again.'
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  /** A mention is still in its channel here, where only the person named should see the notice. */
  const response = channelId.startsWith('D')
    ? await postSlackMessage(
        secret.botToken,
        slackSearchReply(
          { ...job.message, threadTs: slackSearchThreadTimestamp(job.message) },
          text
        ),
        deadline
      )
    : await requestSlackApi({
        accessToken: secret.botToken,
        method: 'chat.postEphemeral',
        body: {
          channel: channelId,
          user: userId,
          text,
          ...(ask?.threadTs ? { thread_ts: ask.threadTs } : {}),
        },
        signal: deadline,
      })
  if (response.status !== 200 || !slackOk(response.data))
    throw new Error('Could not deliver the Slack sender notice')
  await recordSlackSearchOutcome(
    installation,
    result === 'missing_scope' ? 'missing_history_permission' : 'sender_not_confirmed'
  )
  return false
}
