import type { SlackInstallationPrincipal } from '@sim/auth/principal'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { postSlackMessage } from '@/lib/internal/slack/client'
import { runSlackSearchAssistant } from '@/ee/slack-search/application/assistant'
import {
  authorizeSlackSearchInstallation,
  authorizeSlackSearchRedirect,
  requireSlackInstallationPrincipal,
  withSlackSearchOutboundScope,
} from '@/ee/slack-search/application/authorization'
import { routeSlackSearchMentionToDm } from '@/ee/slack-search/application/mention'
import { dispatchSlackSearchTurn } from '@/ee/slack-search/application/outbox'
import { confirmSlackSearchSender } from '@/ee/slack-search/application/sender'
import {
  persistSlackSearchTurn,
  requireSlackSearchTurnLease,
} from '@/ee/slack-search/application/turns'
import { SLACK_SEARCH_QUERY_TOO_LONG } from '@/ee/slack-search/lib/constants'
import { renderSlackSearchRedirect, slackSearchReply } from '@/ee/slack-search/lib/messages'
import type { SlackSearchJob, SlackSearchMessage } from '@/ee/slack-search/lib/types'
import { slackSearchThreadTimestamp } from '@/ee/slack-search/lib/types'

const receiveOperation = Object.freeze({
  id: 'knowledge.slack.receive',
  capability: 'knowledge.use',
  principalKinds: ['slack_installation'] as const,
})
const respondOperation = Object.freeze({
  id: 'knowledge.slack.respond',
  capability: 'knowledge.use',
  principalKinds: ['slack_installation'] as const,
})

function requireMessageBinding(principal: SlackInstallationPrincipal, message: SlackSearchMessage) {
  if (
    principal.appId !== message.appId ||
    principal.teamId !== message.teamId ||
    principal.eventId !== message.eventId
  )
    throw new OrchestrationError(
      'forbidden',
      'Slack event does not match its authenticated context'
    )
}

export const receiveSlackSearchMessage: OperationUseCase<
  typeof receiveOperation,
  SlackSearchMessage,
  string | undefined
> = {
  operation: receiveOperation,
  async execute({ principal, input }) {
    requireSlackInstallationPrincipal(principal)
    requireMessageBinding(principal, input)
    const context = await authorizeSlackSearchInstallation(principal)
    if (!context) {
      if (!input.channelId.startsWith('D') || input.command || input.origin) return
      const redirect = await authorizeSlackSearchRedirect(principal)
      if (!redirect || input.userId === redirect.installation.botUserId) return
      const turnId = await persistSlackSearchTurn({
        installationId: redirect.installation.id,
        revision: redirect.installation.revision,
        credentialId: principal.credentialId,
        credentialVersion: principal.credentialVersion,
        receivedAt: principal.receivedAt.getTime(),
        redirectAppId: redirect.replacement.appId,
        message: { ...input, query: '', queryTooLong: false },
      })
      await dispatchSlackSearchTurn(turnId)
      return turnId
    }
    if (input.userId === context.installation.botUserId) return
    const mention = !input.channelId.startsWith('D')
    const query = mention
      ? input.query.replaceAll(`<@${context.installation.botUserId}>`, '').trim()
      : input.query
    if (!query && !input.queryTooLong) return
    const turnId = await persistSlackSearchTurn({
      installationId: context.installation.id,
      revision: context.installation.revision,
      credentialId: principal.credentialId,
      credentialVersion: principal.credentialVersion,
      receivedAt: principal.receivedAt.getTime(),
      message: { ...input, query },
    })
    if (!input.command) await dispatchSlackSearchTurn(turnId)
    return turnId
  },
}

interface RespondInput {
  job: SlackSearchJob
  turnId: string
  leaseId: string
  controller: AbortController
}

export const respondToSlackSearchMessage: OperationUseCase<
  typeof respondOperation,
  RespondInput,
  void
> = withSlackSearchOutboundScope({
  operation: respondOperation,
  async execute({ principal, input }) {
    requireSlackInstallationPrincipal(principal)
    requireMessageBinding(principal, input.job.message)
    if (input.job.redirectAppId) {
      const { job, controller } = input
      if (!job.message.channelId.startsWith('D') || job.message.command || job.message.origin)
        throw new OrchestrationError('forbidden', 'Slack app redirects require a direct message')
      await requireSlackSearchTurnLease(input.turnId, input.leaseId)
      const context = await authorizeSlackSearchRedirect(principal, job)
      if (!context || context.replacement.appId !== job.redirectAppId)
        throw new OrchestrationError('forbidden', 'Slack Search replacement changed')
      controller.signal.throwIfAborted()
      const response = await postSlackMessage(
        context.secret.botToken,
        renderSlackSearchRedirect(job.message, context.replacement.appId),
        AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
      )
      if (response.status !== 200 || response.data.ok !== true)
        throw new Error('Could not deliver the Slack app handoff')
      return
    }
    if (!input.job.message.queryTooLong && !input.job.message.query)
      throw new OrchestrationError(
        'validation',
        'Send a search query between 1 and 2,000 characters'
      )
    await requireSlackSearchTurnLease(input.turnId, input.leaseId)
    const asked = await authorizeSlackSearchInstallation(principal, input.job)
    if (!asked) throw new OrchestrationError('forbidden', 'Slack Search binding changed')
    if (!(await confirmSlackSearchSender(asked, input.job, input.controller.signal))) return
    const job = await routeSlackSearchMentionToDm(principal, {
      ...input,
      signal: input.controller.signal,
    })
    if (job.message.queryTooLong) {
      /** A mention's private root already contains the length notice. */
      if (!input.job.message.channelId.startsWith('D')) return
      await requireSlackSearchTurnLease(input.turnId, input.leaseId)
      const context = await authorizeSlackSearchInstallation(principal, job)
      if (!context) throw new OrchestrationError('forbidden', 'Slack Search binding changed')
      input.controller.signal.throwIfAborted()
      const response = await postSlackMessage(
        context.secret.botToken,
        slackSearchReply(
          { ...job.message, threadTs: slackSearchThreadTimestamp(job.message) },
          SLACK_SEARCH_QUERY_TOO_LONG
        ),
        AbortSignal.any([input.controller.signal, AbortSignal.timeout(10_000)])
      )
      if (response.status !== 200 || response.data.ok !== true)
        throw new Error('Could not deliver the Slack question length notice')
      return
    }
    await runSlackSearchAssistant(principal, { ...input, job })
  },
})
