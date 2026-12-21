import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats, copilotMessages } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { generateId, isValidUuid } from '@sim/utils/id'
import { isPlainRecord } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import { and, eq, isNull, notExists, sql } from 'drizzle-orm'
import {
  type WorkspaceSearchFilters,
  workspaceSearchFiltersSchema,
} from '@/lib/api/contracts/knowledge/search'
import { resolveOrganizationBillingAttribution } from '@/lib/billing/core/attribution'
import { openSearchAnswer } from '@/lib/billing/search-requests/record'
import { searchRequester } from '@/lib/billing/search-requests/track'
import { authorizeOrganizationAttempt } from '@/lib/core/application/attempt-authorization'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import { withApiKeyCallAudit } from '@/lib/knowledge/application/api-key-audit'
import { KnowledgeUsageLimitExceededError } from '@/lib/knowledge/application/billing'
import { organizationSearchChatOperation } from '@/lib/knowledge/application/chat-operations'
import { loadCopilotSearchIntegrations } from '@/lib/mothership/application/load-search-integrations'
import { stripInteractiveCards } from '@/lib/mothership/chat/answer-text'
import { parseCitationRecord } from '@/lib/mothership/chat/citation-evidence'
import { conversationModeSelection } from '@/lib/mothership/chat/intent'
import { listConversation, listedChats, UNLISTED_CHAT } from '@/lib/mothership/chat/listing'
import { persistCopilotChatTurn } from '@/lib/mothership/chat/messages-store'
import { buildCopilotRequestPayload } from '@/lib/mothership/chat/payload'
import {
  buildPersistedAssistantMessage,
  buildPersistedUserMessage,
  normalizeMessage,
  type PersistedMessage,
  stripToolResultOutput,
} from '@/lib/mothership/chat/persisted-message'
import { MOTHERSHIP_CHAT_DEFAULT_MODEL } from '@/lib/mothership/constants'
import { runHeadlessCopilotLifecycle } from '@/lib/mothership/request/lifecycle/headless'
import {
  acquirePendingChatStream,
  cleanupAbortMarker,
  registerActiveStream,
  releasePendingChatStream,
  startAbortPoller,
  unregisterActiveStream,
} from '@/lib/mothership/request/session/abort'
import { requestExplicitStreamAbort } from '@/lib/mothership/request/session/explicit-abort'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import {
  createSearchChatAnswerStream,
  type SearchChatAnswerUpdate,
} from '@/ee/sim-search/application/chat-answer-stream'
import {
  resolveSearchChatCitations,
  type SearchChatCitation,
  searchChatEvidence,
} from '@/ee/sim-search/application/chat-citations'
import { API_CHAT_SURFACE, SEARCH_MCP_CHAT_SURFACE } from '@/ee/sim-search/application/chat-history'
import { projectOrganizationToolResult } from '@/ee/sim-search/application/organization-tool-result'
import {
  isResolvedSecretModelContentUnchanged,
  projectResolvedSecretModelJsonContent,
} from '@/executor/utils/resolved-secret-content-projection'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('OrganizationSearchChat')
const MAX_RESULT_BYTES = 1024 * 1024
const SEARCH_CHAT_TIMEOUT_MS = 5 * 60 * 1000

export interface OrganizationSearchChatInput {
  organizationId: string
  query: string
  /** A conversation this caller started here earlier, continued with its history. */
  chatId?: string
  filters?: WorkspaceSearchFilters
  resultSecretRegistry: ResolvedSecretTraceRegistry
  signal?: AbortSignal
  /** Identifies this question in the caller's own records; also the message ID of its answer. */
  requestId?: string
  /** Where the question came from; Search MCP unless given. */
  surface?: typeof SEARCH_MCP_CHAT_SURFACE | typeof API_CHAT_SURFACE
  /** Lists the conversation among the person's chats; true unless given. False never unlists one. */
  saveChat?: boolean
  /** Called once the question is admitted and its conversation held, before the Assistant runs. */
  onStart?: () => void
  /** Receives the answer as it is written. */
  onAnswer?: (update: SearchChatAnswerUpdate) => void
}

export interface OrganizationSearchChatResult {
  content: string
  citations: SearchChatCitation[]
  chatId?: string
  conversationUrl?: string
}

function projectMessage(message: PersistedMessage, registry: ResolvedSecretTraceRegistry) {
  const projected = projectResolvedSecretModelJsonContent(
    stripToolResultOutput(message),
    registry,
    MAX_RESULT_BYTES
  )
  if (!projected.safe || !isPlainRecord(projected.value)) {
    throw new OrchestrationError('internal', 'Search answer could not be returned safely')
  }
  return normalizeMessage(projected.value)
}

async function authorize(principal: Principal, organizationId: string) {
  const context = await authorizeOrganizationAttempt(principal, organizationSearchChatOperation, {
    organizationId,
  })
  await requireOrganizationSearchAvailable(context.organizationId)
  return context
}

const CONVERSATION_NOT_FOUND =
  'Conversation not found. Ask without chatId to start a new conversation.'

/**
 * The caller's own live Assistant conversation in this organization, as {@link createConversation}
 * makes them, or undefined. Another member's chat, a deleted one, and an Agent or Plan chat, whose
 * turns need permissions this surface does not grant, are all not found alike.
 */
async function findConversation(chatId: string, userId: string, organizationId: string) {
  if (!isValidUuid(chatId)) return undefined
  const [chat] = await db
    .select({ id: copilotChats.id, listed: sql<boolean>`${listedChats()}` })
    .from(copilotChats)
    .where(
      and(
        eq(copilotChats.id, chatId),
        eq(copilotChats.userId, userId),
        eq(copilotChats.organizationId, organizationId),
        eq(copilotChats.type, 'mothership'),
        isNull(copilotChats.deletedAt),
        sql`${conversationModeSelection} = 'assistant'`
      )
    )
    .limit(1)
  return chat
}

async function createConversation(
  { organizationId, query, surface = SEARCH_MCP_CHAT_SURFACE }: OrganizationSearchChatInput,
  userId: string,
  listed: boolean
) {
  const [chat] = await db
    .insert(copilotChats)
    .values({
      userId,
      organizationId,
      type: 'mothership',
      model: MOTHERSHIP_CHAT_DEFAULT_MODEL,
      title: truncate(query.replace(/\s+/g, ' '), 80),
      lastSeenAt: new Date(),
      /** Names where the conversation started, so chat history can tell it from the Assistant's. */
      config: { surface, ...(listed ? {} : UNLISTED_CHAT) },
    })
    .returning({ id: copilotChats.id })
  if (!chat) throw new OrchestrationError('internal', 'Unable to create a Search conversation')
  return { ...chat, listed }
}

/**
 * Over the API a spent usage limit is an error of its own, not an answer: the upgrade card that says
 * so is for the app.
 */
function requireWithinUsageLimit(content: string): void {
  const [, card] = content.match(/<usage_upgrade>([\s\S]*?)<\/usage_upgrade>/) ?? []
  const payload = parseCitationRecord(card)
  if (typeof payload?.message === 'string')
    throw new KnowledgeUsageLimitExceededError(payload.message)
}

/**
 * Runs the existing organization Assistant for this caller: in a new private conversation, or as
 * a follow-up in one of the caller's own conversations, whose earlier turns the Assistant reads.
 * One question at a time holds a conversation; a follow-up sent while it answers is refused.
 */
export const organizationSearchChat: OperationUseCase<
  typeof organizationSearchChatOperation,
  OrganizationSearchChatInput,
  OrganizationSearchChatResult
> = {
  operation: organizationSearchChatOperation,
  execute: ({ principal, input, request }) =>
    withApiKeyCallAudit(
      {
        principal,
        organizationId: input.organizationId,
        operation: organizationSearchChatOperation,
        tool: 'chat',
        request,
      },
      () => answerSearchChat(principal, input)
    ),
}

async function answerSearchChat(
  principal: Principal,
  input: OrganizationSearchChatInput
): Promise<OrganizationSearchChatResult> {
  const { userId, organizationId } = await authorize(principal, input.organizationId)
  /** Search admits only the person's own session, key or OAuth token. */
  const userIsActing = principalHoldsGrants(principal, userId)
  input.signal?.throwIfAborted()
  const query = input.query.trim()
  if (!query || query.length > 8192) {
    throw new OrchestrationError(
      'validation',
      'A question between 1 and 8192 characters is required'
    )
  }
  const filters = workspaceSearchFiltersSchema.strict().parse(input.filters ?? {})
  const registry = input.resultSecretRegistry
  if (!isResolvedSecretModelContentUnchanged({ query, filters }, registry)) {
    throw new OrchestrationError(
      'validation',
      'The question contains protected content. Rephrase it.'
    )
  }
  const resumed = input.chatId !== undefined
  const existing =
    input.chatId === undefined
      ? undefined
      : await findConversation(input.chatId, userId, organizationId)
  if (resumed && !existing) throw new OrchestrationError('not_found', CONVERSATION_NOT_FOUND)
  const billingAttribution = await resolveOrganizationBillingAttribution({
    actorUserId: userId,
    organizationId,
  })
  input.signal?.throwIfAborted()
  const isApi = input.surface === API_CHAT_SURFACE
  const saveChat = input.saveChat ?? true
  const chat =
    existing ?? (await createConversation({ ...input, organizationId, query }, userId, saveChat))
  let listed = chat.listed

  const chatId = chat.id
  const messageId = input.requestId ?? generateId()
  const controller = new AbortController()
  let running = false
  let persisted = false
  let explicitAbort: Promise<void> | undefined
  let lockPoller: ReturnType<typeof setInterval> | undefined
  const abort = () => {
    controller.abort(new DOMException('Search chat cancelled', 'AbortError'))
    if (running && !explicitAbort) {
      explicitAbort = requestExplicitStreamAbort({
        streamId: messageId,
        userId,
        chatId,
      })
        .then(() => undefined)
        .catch(() => logger.warn('Unable to stop Search chat remotely', { chatId }))
    }
  }
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    abort()
  }, SEARCH_CHAT_TIMEOUT_MS)
  input.signal?.addEventListener('abort', abort, { once: true })
  if (input.signal?.aborted) abort()

  try {
    if (!(await acquirePendingChatStream(chatId, messageId, 0)))
      throw new OrchestrationError(
        'conflict',
        'This conversation is still answering an earlier question. Wait for that answer, then ask again.'
      )
    /** Renews the chat lock for the whole turn and lets Stop in the app cancel it. */
    registerActiveStream(messageId, controller)
    lockPoller = startAbortPoller(messageId, controller, { chatId })
    controller.signal.throwIfAborted()
    await openSearchAnswer(messageId, {
      ...searchRequester(principal),
      organizationId,
      surface: isApi ? 'api' : 'mcp',
      chatId,
      startedAt: new Date(),
    })
    input.onStart?.()
    const stream = input.onAnswer && createSearchChatAnswerStream(registry, input.onAnswer)
    running = true
    const payload = await buildCopilotRequestPayload({
      message: query,
      userMessageId: messageId,
      userId,
      userIsActing,
      organizationId,
      chatId,
      mode: 'assistant',
      model: '',
      assistantSearch: filters,
      workspaceContext: await loadCopilotSearchIntegrations({
        userId,
        userIsActing,
        organizationId,
        chatId,
        messageId,
        signal: controller.signal,
      }),
    })
    const result = await runHeadlessCopilotLifecycle(payload, {
      userId,
      organizationId,
      chatId,
      simRequestId: messageId,
      workerRoute: '/api/mothership',
      interactive: false,
      autoExecuteTools: true,
      secretActorUserId: null,
      userIsActing,
      billingAttribution,
      resolvedSecretTraceRegistry: registry,
      abortSignal: controller.signal,
      ...(isApi ? { memberActivitySurface: 'api' } : {}),
      ...(stream ? { onEvent: stream.onEvent } : {}),
    })
    running = false
    controller.signal.throwIfAborted()
    if (!result.success || result.cancelled) {
      throw new OrchestrationError(
        'internal',
        'The assistant could not finish this answer. Try again.'
      )
    }
    if (isApi) requireWithinUsageLimit(result.content)
    if (!result.content.trim()) {
      throw new OrchestrationError('internal', 'The assistant returned no answer. Try again.')
    }
    await authorize(principal, organizationId)
    controller.signal.throwIfAborted()
    const userMessage = projectMessage(
      buildPersistedUserMessage({ id: messageId, content: query, requestMode: 'assistant' }),
      registry
    )
    const assistantMessage = projectMessage(
      buildPersistedAssistantMessage(result, messageId, 'assistant'),
      registry
    )
    /** MCP clients receive text; interactive Chat cards stay only in the saved transcript. */
    const answer = resolveSearchChatCitations(
      stripInteractiveCards(assistantMessage.content),
      searchChatEvidence(result.toolCalls)
    )
    if (!answer.content.trim())
      throw new OrchestrationError('internal', 'The assistant returned no answer. Try again.')
    if (!isResolvedSecretModelContentUnchanged(answer, registry)) {
      throw new OrchestrationError('internal', 'Search answer could not be returned safely')
    }
    try {
      await persistCopilotChatTurn(chatId, [userMessage, assistantMessage])
      persisted = true
      if (saveChat && !listed) {
        await listConversation(chatId)
        listed = true
      }
    } catch {
      logger.warn('Unable to save Search chat transcript', { chatId })
    }
    /** A conversation that already existed stays resumable even when this turn was not saved. */
    const conversation: Pick<OrganizationSearchChatResult, 'chatId' | 'conversationUrl'> =
      persisted || resumed
        ? {
            chatId,
            ...(listed
              ? {
                  conversationUrl: `${getBaseUrl()}/o/${encodeURIComponent(organizationId)}/chat/${encodeURIComponent(chatId)}`,
                }
              : {}),
          }
        : {}
    controller.signal.throwIfAborted()
    const { value } = projectOrganizationToolResult({ ...answer, ...conversation }, registry)
    stream?.finish(value.content)
    return value
  } catch (error) {
    if (timedOut) {
      throw new OrchestrationError(
        'unavailable',
        `The Assistant did not finish within ${SEARCH_CHAT_TIMEOUT_MS / 60_000} minutes. Try again, or ask a narrower question.`,
        { cause: error }
      )
    }
    /**
     * Stopped from elsewhere: the app, a deleted chat, a removed member, or a lost lock. Whoever may
     * no longer ask is told that first.
     */
    if (isApi && controller.signal.aborted && !input.signal?.aborted) {
      await authorize(principal, organizationId)
      throw new OrchestrationError('conflict', 'This answer was stopped. Ask again to get one.', {
        cause: error,
      })
    }
    throw error
  } finally {
    if (running) abort()
    running = false
    clearTimeout(timeout)
    input.signal?.removeEventListener('abort', abort)
    await explicitAbort
    if (lockPoller) {
      clearInterval(lockPoller)
      unregisterActiveStream(messageId)
      await cleanupAbortMarker(messageId)
    }
    await releasePendingChatStream(chatId, messageId)
    /**
     * Retain run diagnostics, but keep an unsuccessful empty conversation this turn created out
     * of history. A resumed one stays even when empty, as a conversation started in the app can be.
     */
    if (!persisted && !resumed) {
      try {
        await db.transaction(async (tx) => {
          const ownedChat = and(
            eq(copilotChats.id, chatId),
            eq(copilotChats.userId, userId),
            eq(copilotChats.organizationId, organizationId),
            isNull(copilotChats.deletedAt)
          )
          /** Serialize with transcript persistence before taking the no-messages snapshot. */
          const [locked] = await tx
            .select({ id: copilotChats.id })
            .from(copilotChats)
            .where(ownedChat)
            .for('update')
          if (!locked) return
          await tx
            .update(copilotChats)
            .set({ deletedAt: new Date() })
            .where(
              and(
                ownedChat,
                notExists(
                  tx
                    .select({ id: copilotMessages.id })
                    .from(copilotMessages)
                    .where(eq(copilotMessages.chatId, chatId))
                )
              )
            )
        })
      } catch (error) {
        logger.warn('Unable to remove empty Search conversation from history', { chatId, error })
      }
    }
  }
}
