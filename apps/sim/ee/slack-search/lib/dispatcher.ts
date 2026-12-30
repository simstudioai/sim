import { readSlackAsk } from '@/lib/webhooks/slack-ask'
import { receiveSlackSearchHome } from '@/ee/slack-search/application/home'
import { receiveSlackSearchMessage } from '@/ee/slack-search/application/process-message'
import { slackSearchStopSchema, stopSlackSearchThread } from '@/ee/slack-search/application/stop'
import { parseSlackSearchHomeEvent } from '@/ee/slack-search/lib/home'
import { parseSlackSearchMessage } from '@/ee/slack-search/lib/types'

/** Routes authenticated Slack payloads to named application handlers. Unsupported interactions acknowledge immediately. */
export async function dispatchSlackSearch(input: {
  credentialId: string
  credentialVersion: string
  body: unknown
  receivedAt: number
}) {
  const home = parseSlackSearchHomeEvent(input.body)
  if (home) {
    await receiveSlackSearchHome.execute({
      principal: {
        kind: 'slack_installation',
        credentialId: input.credentialId,
        credentialVersion: input.credentialVersion,
        appId: home.appId,
        teamId: home.teamId,
        eventId: home.eventId,
        receivedAt: new Date(input.receivedAt),
      },
      input: home,
    })
    return
  }
  const stopped = slackSearchStopSchema.safeParse(input.body)
  if (stopped.success) {
    await stopSlackSearchThread.execute({
      principal: {
        kind: 'slack_installation',
        credentialId: input.credentialId,
        credentialVersion: input.credentialVersion,
        appId: stopped.data.api_app_id,
        teamId: stopped.data.team_id,
        eventId: stopped.data.event_id,
        receivedAt: new Date(input.receivedAt),
      },
      input: stopped.data,
    })
    return
  }
  const message = parseSlackSearchMessage(input.body)
  if (!message) return
  await receiveSlackSearchMessage.execute({
    principal: {
      kind: 'slack_installation',
      credentialId: input.credentialId,
      credentialVersion: input.credentialVersion,
      appId: message.appId,
      teamId: message.teamId,
      eventId: message.eventId,
      receivedAt: new Date(input.receivedAt),
    },
    input: { ...message, ask: readSlackAsk(input.body, input.credentialId, input.receivedAt) },
  })
}
