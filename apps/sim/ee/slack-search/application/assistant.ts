import type {
  OrganizationDelegatedPrincipal,
  SlackInstallationPrincipal,
} from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { resolveOrganizationBillingAttribution } from '@/lib/billing/core/attribution'
import { closeSearchAnswer, openSearchAnswer } from '@/lib/billing/search-requests/record'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { getSlackSearchSender } from '@/lib/internal/slack/search-client'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { loadCopilotSearchIntegrations } from '@/lib/mothership/application/load-search-integrations'
import { createRunSegment, updateRunStatus } from '@/lib/mothership/async-runs/repository'
import { buildCopilotRequestPayload } from '@/lib/mothership/chat/payload'
import {
  buildPersistedAssistantMessage,
  normalizeMessage,
  withStoppedContentBlock,
} from '@/lib/mothership/chat/persisted-message'
import { finalizeAssistantTurn } from '@/lib/mothership/chat/terminal-state'
import { prepareCopilotEnvironmentContext } from '@/lib/mothership/environment-context'
import { runHeadlessCopilotLifecycle } from '@/lib/mothership/request/lifecycle/headless'
import {
  acquirePendingChatStream,
  cleanupAbortMarker,
  getChatStreamLockOwners,
  registerActiveStream,
  releasePendingChatStream,
  startAbortPoller,
  unregisterActiveStream,
} from '@/lib/mothership/request/session/abort'
import { AbortReason, isExplicitStopReason } from '@/lib/mothership/request/session/abort-reason'
import type { OrchestratorResult } from '@/lib/mothership/request/types'
import { organizationRoutes } from '@/lib/navigation/paths'
import { recordMemberActivity } from '@/lib/organizations/member-activity/record'
import { authorizeSlackSearchInstallation } from '@/ee/slack-search/application/authorization'
import {
  persistSlackSearchQuestion,
  resolveSlackSearchChat,
  slackSearchChatOperation,
} from '@/ee/slack-search/application/chat'
import {
  resolveSlackSearchMember,
  SlackSearchIdentityError,
} from '@/ee/slack-search/application/identity'
import { sendSlackSearchOnboarding } from '@/ee/slack-search/application/onboarding'
import { recordSlackSearchOutcome } from '@/ee/slack-search/application/repository'
import { confirmSlackSearchSender } from '@/ee/slack-search/application/sender'
import { generateSlackSearchChatTitle } from '@/ee/slack-search/application/title'
import {
  requireSlackSearchTurnLease,
  wasSlackSearchTurnStopped,
} from '@/ee/slack-search/application/turns'
import { SlackSearchAssistantStream } from '@/ee/slack-search/lib/assistant-stream'
import { deliverSlackSearchConnections } from '@/ee/slack-search/lib/connections'
import {
  SLACK_SEARCH_FAILED_ANSWER,
  SLACK_SEARCH_MAX_DURATION_SECONDS,
} from '@/ee/slack-search/lib/constants'
import { type SlackSearchJob, slackSearchThreadTimestamp } from '@/ee/slack-search/lib/types'
import { projectResolvedSecretDiagnosticContent } from '@/executor/utils/resolved-secret-content-projection'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('SlackSearchAssistant')

/** Creates narrowly scoped, short-lived authority for the current verified Slack sender. */
function slackSearchMemberPrincipal(
  job: SlackSearchJob,
  organizationId: string,
  userId: string
): OrganizationDelegatedPrincipal {
  const issuedAt = new Date()
  return {
    kind: 'organization_delegated',
    serviceId: 'slack-search',
    organizationId,
    subjectUserId: userId,
    delegationId: `${job.installationId}:${job.message.eventId}`,
    audience: 'sim:knowledge',
    issuedAt,
    expiresAt: new Date(issuedAt.getTime() + 60_000),
    resourceScope: { installationId: job.installationId, eventId: job.message.eventId },
  }
}

/** Runs the product's organization Assistant with its ordinary tools, chat lock, billing, and persistence. */
export async function runSlackSearchAssistant(
  principal: SlackInstallationPrincipal,
  input: {
    job: SlackSearchJob
    turnId: string
    leaseId: string
    controller: AbortController
  }
) {
  const { job, controller, turnId, leaseId } = input
  const context = await authorizeSlackSearchInstallation(principal, job)
  if (!context) throw new OrchestrationError('forbidden', 'Sim Search in Slack is disabled')
  const { installation, secret } = context
  const sender = await getSlackSearchSender(
    secret.botToken,
    job.message.userId,
    installation.teamId,
    controller.signal
  )
  if (!sender) throw new SlackSearchIdentityError()
  if (!(await confirmSlackSearchSender(context, job, controller.signal))) return
  const resolveMember = () =>
    resolveSlackSearchMember({
      appKind: secret.appKind,
      organizationId: installation.organizationId,
      teamId: installation.teamId,
      slackUserId: job.message.userId,
      email: sender.email,
    })
  let userId: string
  try {
    userId = await resolveMember()
  } catch (error) {
    if (!(error instanceof SlackSearchIdentityError)) throw error
    await sendSlackSearchOnboarding(principal, {
      job,
      turnId,
      leaseId,
      email: sender.email,
      reason: error.reason === 'slack_account_required' ? 'slack_account' : 'account',
      signal: controller.signal,
    })
    return
  }
  const memberPrincipal = () => slackSearchMemberPrincipal(job, installation.organizationId, userId)
  await authorizeOrganizationOperation(
    memberPrincipal(),
    knowledgeOperations.search.organizationOperation,
    installation
  )
  const chat = await resolveSlackSearchChat(memberPrincipal(), job)
  const messageId = turnId
  if (!(await acquirePendingChatStream(chat.id, messageId)))
    throw new Error('The private conversation is already answering another question')
  registerActiveStream(messageId, controller)
  const abortPoller = startAbortPoller(messageId, controller, { chatId: chat.id })
  let questionPersisted = false
  let titleTask: Promise<void> | undefined
  let runId: string | undefined
  let result: OrchestratorResult | undefined
  let failed = true
  let failure: Error | undefined
  let registry: ResolvedSecretTraceRegistry | undefined
  let stream: SlackSearchAssistantStream | undefined
  let checking = false
  const checkAccess = async (signal: AbortSignal = controller.signal) => {
    signal.throwIfAborted()
    await requireSlackSearchTurnLease(turnId, leaseId)
    if (!(await authorizeSlackSearchInstallation(principal, job)))
      throw new OrchestrationError('forbidden', 'Sim Search in Slack is disabled')
    if ((await resolveMember()) !== userId) throw new SlackSearchIdentityError()
    await authorizeOrganizationOperation(memberPrincipal(), slackSearchChatOperation, installation)
    await authorizeOrganizationOperation(
      memberPrincipal(),
      knowledgeOperations.search.organizationOperation,
      installation
    )
    const owners = await getChatStreamLockOwners([chat.id])
    if (owners.status !== 'verified' || owners.ownersByChatId.get(chat.id) !== messageId)
      throw new Error('Conversation stream ownership was lost')
  }
  const accessPoller = setInterval(() => {
    if (checking || controller.signal.aborted) return
    checking = true
    void checkAccess()
      .catch((error: unknown) => controller.abort(error))
      .finally(() => {
        checking = false
      })
  }, 2000)
  try {
    await checkAccess()
    await persistSlackSearchQuestion(chat.id, userId, messageId, job.message.query)
    questionPersisted = true
    await openSearchAnswer(messageId, {
      organizationId: installation.organizationId,
      userId,
      surface: 'slack',
      authKind: principal.kind,
      chatId: chat.id,
      startedAt: new Date(job.receivedAt),
    })
    recordMemberActivity({
      userId,
      surface: 'slack',
      scope: { kind: 'organization', organizationId: installation.organizationId },
    })
    titleTask = generateSlackSearchChatTitle(memberPrincipal(), {
      job,
      signal: controller.signal,
      beforePersist: checkAccess,
    }).catch((error: unknown) => {
      logger.error('Slack chat title generation failed', { chatId: chat.id, error })
    })
    const environmentContext = await prepareCopilotEnvironmentContext(userId, undefined, {
      includeSecrets: false,
    })
    registry = environmentContext.resolvedSecretTraceRegistry
    const executionId = generateId()
    const run = await createRunSegment({
      executionId,
      organizationId: installation.organizationId,
      chatId: chat.id,
      userId,
      streamId: messageId,
      model: chat.model,
      status: 'active',
    })
    if (!run) throw new Error('Could not persist Assistant execution')
    runId = run.id
    /** Admission found the turn stopped or its chat deleted: it ends as that Stop would. */
    if (run.status === 'cancelled') {
      controller.abort(AbortReason.UserStop)
      controller.signal.throwIfAborted()
    }
    const responseStream = new SlackSearchAssistantStream({
      token: secret.botToken,
      channel: job.message.channelId,
      threadTs: slackSearchThreadTimestamp(job.message),
      slackUserId: job.message.userId,
      integrationsUrl: new URL(
        organizationRoutes(installation.organizationId).integrations,
        getBaseUrl()
      ).href,
      controller,
      registry: environmentContext.resolvedSecretTraceRegistry,
      beforeDelivery: checkAccess,
      beforeCleanup: checkAccess,
      deliverConnections: (targets) =>
        deliverSlackSearchConnections({
          targets,
          token: secret.botToken,
          organizationId: installation.organizationId,
          userId,
          userIsActing: true,
          chatId: chat.id,
          turnId,
          channel: job.message.channelId,
          slackUserId: job.message.userId,
          signal: controller.signal,
          beforeDelivery: checkAccess,
        }),
    })
    stream = responseStream
    const payload = await buildCopilotRequestPayload({
      message: job.message.query,
      userId,
      userIsActing: true,
      userMessageId: messageId,
      organizationId: installation.organizationId,
      chatId: chat.id,
      mode: 'assistant',
      workspaceContext: await loadCopilotSearchIntegrations({
        userId,
        userIsActing: true,
        organizationId: installation.organizationId,
        chatId: chat.id,
        messageId,
        signal: controller.signal,
      }),
      model: '',
    })
    const billingAttribution = await resolveOrganizationBillingAttribution({
      actorUserId: userId,
      organizationId: installation.organizationId,
    })
    await responseStream.start()
    result = await runHeadlessCopilotLifecycle(payload, {
      userId,
      organizationId: installation.organizationId,
      chatId: chat.id,
      executionId,
      runId,
      workerRoute: '/api/mothership',
      billingAttribution,
      environmentContext,
      resolvedSecretTraceRegistry: environmentContext.resolvedSecretTraceRegistry,
      abortSignal: controller.signal,
      timeout: SLACK_SEARCH_MAX_DURATION_SECONDS * 1000,
      autoExecuteTools: true,
      /** The Slack member asking is the Sim member the installation mapped them to. */
      userIsActing: true,
      searchSurface: 'slack',
      memberActivitySurface: 'slack',
      onEvent: async (event) => {
        try {
          await responseStream.onEvent(event)
        } catch (error) {
          controller.abort(error)
          throw error
        }
      },
    })
    responseStream.assertHealthy()
    controller.signal.throwIfAborted()
    if (!result.success) {
      await responseStream.finishWithError()
      throw new Error('Organization Assistant did not complete')
    }
    await checkAccess()
    await responseStream.finish(result)
    failed = false
    await recordSlackSearchOutcome(installation, 'success')
  } catch (error) {
    failure = toError(error)
    controller.abort(error)
    const failedStream = stream
    const outcomes = await Promise.allSettled([
      ...(failedStream
        ? [
            wasSlackSearchTurnStopped(turnId, leaseId).then((stopped) =>
              stopped ? undefined : failedStream.terminateAfterFailure()
            ),
          ]
        : []),
      recordSlackSearchOutcome(installation, 'assistant_or_delivery_failed'),
    ])
    const errors = outcomes.flatMap((outcome) =>
      outcome.status === 'rejected' ? [outcome.reason] : []
    )
    if (errors.length)
      failure = new AggregateError(
        [failure, ...errors],
        'Slack turn cleanup or outcome persistence failed'
      )
  } finally {
    await titleTask
    clearInterval(accessPoller)
    clearInterval(abortPoller)
    try {
      if (questionPersisted) {
        const stopped = failed && (await wasSlackSearchTurnStopped(turnId, leaseId))
        const terminalResult: OrchestratorResult = result ?? {
          success: false,
          content: '',
          contentBlocks: [],
          toolCalls: [],
        }
        const historyResult: OrchestratorResult =
          failed && !stopped
            ? {
                ...terminalResult,
                content: [terminalResult.content, SLACK_SEARCH_FAILED_ANSWER]
                  .filter(Boolean)
                  .join('\n\n'),
                contentBlocks: [
                  ...terminalResult.contentBlocks,
                  { type: 'text', content: SLACK_SEARCH_FAILED_ANSWER, timestamp: Date.now() },
                ],
              }
            : terminalResult
        let message = buildPersistedAssistantMessage(historyResult, messageId, 'assistant')
        if (result) {
          const projection = projectResolvedSecretDiagnosticContent(message, registry)
          if (
            !projection.safe ||
            !isRecordLike(projection.value) ||
            projection.value.role !== 'assistant' ||
            typeof projection.value.id !== 'string' ||
            typeof projection.value.content !== 'string'
          ) {
            failure = new Error('Assistant history could not be safely projected', {
              cause: failure,
            })
            message = buildPersistedAssistantMessage(
              {
                success: false,
                content: 'This Slack turn could not be safely saved.',
                contentBlocks: [],
                toolCalls: [],
              },
              messageId,
              'assistant'
            )
          } else message = normalizeMessage(projection.value)
        }
        const finalized = await finalizeAssistantTurn({
          chatId: chat.id,
          userMessageId: messageId,
          userId,
          assistantMessage: stopped ? withStoppedContentBlock(message) : message,
        })
        if (!finalized.appendedAssistant)
          failure = new Error('Could not persist the Slack Assistant response', { cause: failure })
      }
    } catch (error) {
      failure = failure
        ? new AggregateError([failure, error], 'Slack turn and history persistence failed')
        : toError(error)
    } finally {
      /** Any failure, including a failed save, is an error unless its user stopped the turn. */
      let cancelled = failed && isExplicitStopReason(controller.signal.reason)
      if (failed && !cancelled) {
        try {
          cancelled = await wasSlackSearchTurnStopped(turnId, leaseId)
        } catch (error) {
          logger.warn('Slack turn Stop could not be read; recording it as an error', {
            turnId,
            error: getErrorMessage(error),
          })
        }
      }
      if (runId) {
        /**
         * This turn admitted its own run, so it records the one terminal status no other
         * path will, after its outcome and response were saved.
         */
        try {
          await updateRunStatus(runId, !failure ? 'complete' : cancelled ? 'cancelled' : 'error')
        } catch (error) {
          failure = failure
            ? new AggregateError([failure, error], 'Slack turn run status could not be recorded')
            : toError(error)
        }
      }
      await closeSearchAnswer(messageId, !failure ? 'success' : cancelled ? 'cancelled' : 'error')
      unregisterActiveStream(messageId)
      await releasePendingChatStream(chat.id, messageId)
      await cleanupAbortMarker(messageId)
    }
  }
  if (failure) throw failure
}
