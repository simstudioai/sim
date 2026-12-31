import { type CallToolResult, McpServer, type ServerContext } from '@modelcontextprotocol/server'
import { resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { parseRetryAfter } from '@sim/utils/retry'
import type { NextRequest } from 'next/server'
import { chatSearchMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import type { V2ApiKeyAuthContext } from '@/lib/api/server/routes/v2-api-key-auth'
import { v2RateLimits } from '@/lib/api/server/routes/v2-json-route'
import { recordSearchRequest } from '@/lib/billing/search-requests/record'
import { searchFailureResult, searchRequester } from '@/lib/billing/search-requests/track'
import { SEARCH_TOOL_REQUEST_TYPES } from '@/lib/billing/search-requests/types'
import { admitsPersonalApiKey, type ApplicationOperation } from '@/lib/core/application'
import { refuseOrganizationApiKey } from '@/lib/core/application/organization-api-key-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { afterResponse } from '@/lib/core/utils/after-response'
import {
  ORGANIZATION_TOOL_CATALOG,
  ORGANIZATION_TOOL_NAMES,
  type OrganizationToolEntry,
  type OrganizationToolName,
  organizationToolTitle,
} from '@/lib/internal/organization-search/catalog'
import { organizationSearchChatOperation } from '@/lib/knowledge/application/chat-operations'
import { toolError } from '@/lib/mcp/tool-result'
import { ORGANIZATION_TOOLS } from '@/ee/sim-search/application/organization-tool-registry'
import { projectOrganizationToolResult } from '@/ee/sim-search/application/organization-tool-result'
import { callerErrorMessage } from '@/ee/sim-search/application/organization-tools'
import {
  recordOrganizationSearchMcpActivity,
  type SearchMcpActivityInput,
} from '@/ee/sim-search/lib/mcp/activity'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('KnowledgeMcp')

/** Next.js rejects with `ResponseAborted` when the client disconnects before the response. */
function isResponseAborted(error: unknown): boolean {
  return error instanceof Error && error.name === 'ResponseAborted'
}

/** The annotations of every read-only Search MCP tool. */
const KNOWLEDGE_MCP_READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

/**
 * Runs one Search MCP tool call: rate limit, cancellation, error projection and activity.
 */
type KnowledgeMcpToolRunner = (
  toolName: SearchMcpActivityInput['toolName'],
  operation: ApplicationOperation,
  toolSignal: AbortSignal,
  run: (
    registry: ResolvedSecretTraceRegistry,
    signal: AbortSignal,
    /**
     * Admits further operations for a call whose size is known only once it runs, before it does
     * that work. Resolves to the rate-limit message when the budget cannot cover them.
     */
    charge: (cost: number) => Promise<string | undefined>,
    /** The call's Search request, which an answer keeps open while it is written. */
    requestId: string
  ) => Promise<CallToolResult>,
  /** Operations the call performs for the rate limit, such as each document a batched read reads. */
  cost?: number
) => Promise<CallToolResult>

function projectResult(value: unknown, registry: ResolvedSecretTraceRegistry): CallToolResult {
  const { text } = projectOrganizationToolResult(value, registry)
  return { content: [{ type: 'text', text }] }
}

/** Characters of text a tool result hands the client. */
function resultCharacters(result: CallToolResult): number {
  return result.content.reduce(
    (total, part) => total + (part.type === 'text' ? part.text.length : 0),
    0
  )
}

interface KnowledgeMcpContext {
  organizationId: string
  request: NextRequest
  auth: V2ApiKeyAuthContext
  /** Registers search_people, which its use cases authorize on every call. */
  searchPeople?: boolean
}

/** What a caller is told when the rate limit refuses a call, with when to retry if known. */
function rateLimitMessage(limited: Response): string {
  const retryAfter = parseRetryAfter(limited.headers.get('Retry-After'), Number.MAX_SAFE_INTEGER)
  return retryAfter === null
    ? 'API rate limit exceeded. Please try again later.'
    : `API rate limit exceeded. Retry in ${Math.ceil(retryAfter / 1000)} seconds.`
}

/** A request owns its server; no credential or principal survives into another HTTP request. */
export function createKnowledgeMcpServer(context: KnowledgeMcpContext): McpServer {
  const { request, auth, organizationId } = context
  const principal = auth.principal
  /** Search MCP never admits an organization key; asserting so narrows `principal.kind` for the activity record. */
  refuseOrganizationApiKey(principal)
  const server = new McpServer({ name: 'Sim Search', version: '1.0.0' })

  const execute: KnowledgeMcpToolRunner = async (toolName, operation, toolSignal, run, cost) => {
    const startedAt = performance.now()
    const requestedAt = new Date()
    const requestId = generateId()
    const signal = AbortSignal.any([request.signal, toolSignal])
    let outcome: SearchMcpActivityInput['outcome'] = 'error'
    /** A call the rate limit turned away before it started is not a Search request. */
    let turnedAway = false
    /** A Search request that Sim declined; the activity record has no such outcome and keeps `error`. */
    let refused = false
    let resultChars: number | undefined
    try {
      signal.throwIfAborted()
      const limited = await v2RateLimits.publicApi.enforce(request, auth, operation, cost)
      signal.throwIfAborted()
      if (limited) {
        outcome = 'rate_limited'
        turnedAway = true
        return toolError(rateLimitMessage(limited))
      }
      const charge = async (more: number) => {
        if (more <= 0) return undefined
        signal.throwIfAborted()
        const rejected = await v2RateLimits.publicApi.enforce(request, auth, operation, more)
        signal.throwIfAborted()
        if (!rejected) return undefined
        outcome = 'rate_limited'
        return rateLimitMessage(rejected)
      }
      const result = await run(new ResolvedSecretTraceRegistry(), signal, charge, requestId)
      outcome = signal.aborted ? 'cancelled' : result.isError ? 'error' : 'success'
      resultChars = resultCharacters(result)
      return result
    } catch (error) {
      if (signal.aborted) outcome = 'cancelled'
      else if (outcome !== 'rate_limited') refused = searchFailureResult(error) === 'refused'
      const message = callerErrorMessage(error)
      if (message) return toolError(message)
      if (!signal.aborted && !isResponseAborted(error))
        logger.error('Knowledge MCP operation failed', { operation: operation.id, error })
      return toolError('Unable to complete this operation. Please try again.')
    } finally {
      const activity: SearchMcpActivityInput = {
        toolName,
        organizationId,
        userId: resolvePrincipalSubjectUserId(principal) ?? null,
        authKind: principal.kind,
        oauthClientId: principal.kind === 'oauth_access_token' ? principal.clientId : null,
        clientName: principal.kind === 'oauth_access_token' ? (principal.clientName ?? null) : null,
        outcome,
        durationMs: Math.round(performance.now() - startedAt),
        createdAt: new Date(),
      }
      logger.info('Knowledge MCP tool completed', {
        toolName,
        operation: operation.id,
        organizationId,
        userId: activity.userId,
        outcome,
        durationMs: activity.durationMs,
        resultChars,
      })
      afterResponse(() => recordOrganizationSearchMcpActivity(activity))
      if (!turnedAway)
        await recordSearchRequest({
          id: requestId,
          ...searchRequester(principal),
          organizationId,
          type: SEARCH_TOOL_REQUEST_TYPES[toolName],
          surface: 'mcp',
          startedAt: requestedAt,
          outcome: refused ? 'refused' : outcome,
        })
    }
  }

  /** Only a person has a chat history, activity, or sources to rank experts from; a workspace API key acts for no one. */
  const personal = Boolean(resolvePrincipalSubjectUserId(principal))
  /** A personal key has only the tools its scopes cover; every other credential reaches them all. */
  const reachesOperation = (operation: ApplicationOperation) =>
    principal.kind !== 'personal_api_key' || admitsPersonalApiKey(principal, operation)
  const granted = {
    person: personal,
    people: Boolean(context.searchPeople),
  }
  /** Whether this caller has a tool, so the server lists only those and descriptions point only to them. */
  const offers = (name: OrganizationToolName): boolean => {
    if (!reachesOperation(ORGANIZATION_TOOLS[name].operation)) return false
    const { requires }: OrganizationToolEntry = ORGANIZATION_TOOL_CATALOG[name]
    return !requires || granted[requires]
  }

  const registerOrganizationTool = (name: OrganizationToolName) => {
    if (!offers(name)) return
    const { inputSchema, description } = ORGANIZATION_TOOL_CATALOG[name]
    const tool = ORGANIZATION_TOOLS[name]
    server.registerTool(
      name,
      {
        title: organizationToolTitle(name),
        description: description({ surface: 'mcp', offers }),
        inputSchema,
        annotations: KNOWLEDGE_MCP_READ_ONLY,
      },
      async (input: unknown, ctx: ServerContext) => {
        const call = tool.prepare(input)
        return execute(
          name,
          call.operation,
          ctx.mcpReq.signal,
          (registry, signal, charge) =>
            call.run(
              {
                principal,
                organizationId,
                registry,
                signal,
                request,
                surface: 'mcp',
                /** Each further account is a separate provider read, admitted before any is read. */
                admitReads: async (reads) => {
                  const rejected = await charge(reads - 1)
                  if (rejected) throw new OrchestrationError('unavailable', rejected)
                },
              },
              (result) => projectResult(result, registry)
            ),
          call.cost
        )
      }
    )
  }

  // Clients have always listed chat right after the two source tools.
  const [search, readDocument, ...rest] = ORGANIZATION_TOOL_NAMES
  registerOrganizationTool(search)
  registerOrganizationTool(readDocument)
  if (reachesOperation(organizationSearchChatOperation)) {
    server.registerTool(
      'chat',
      {
        title: 'Chat',
        description:
          'Ask the Sim Assistant to research a question in your accessible organization sources and write a cited answer. It runs its own multi-step search, so it usually takes 30 to 60 seconds and returns a synthesized answer rather than the sources. To answer a question yourself, use search and read_document, which return sources in seconds; use chat only when the user asks for the Sim Assistant’s answer. Starts a new private conversation and returns its chatId; pass that chatId with the next question to ask a follow-up that builds on the earlier answers. Use source, modifiedAfter, or documentIds to narrow the evidence. Citations carry a documentId (absent for web pages) to read the source with read_document. It searches the public web only when your sources lack the answer, and makes no source changes.',
        inputSchema: chatSearchMcpSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      async ({ query, chatId, ...filters }, ctx) =>
        execute(
          'chat',
          organizationSearchChatOperation,
          ctx.mcpReq.signal,
          async (registry, signal, _charge, requestId) => {
            const { organizationSearchChat } = await import('@/ee/sim-search/application/chat')
            const result = await organizationSearchChat.execute({
              principal,
              input: {
                organizationId,
                query,
                chatId,
                requestId,
                filters,
                resultSecretRegistry: registry,
                signal,
              },
              request,
            })
            return projectResult(result, registry)
          }
        )
    )
  }
  for (const name of rest) registerOrganizationTool(name)

  return server
}
