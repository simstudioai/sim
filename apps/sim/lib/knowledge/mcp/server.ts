import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { parseRetryAfter } from '@sim/utils/retry'
import type { NextRequest } from 'next/server'
import {
  chatSearchMcpSchema,
  liveSearchMcpSchema,
  readLiveDocumentMcpSchema,
} from '@/lib/api/contracts/knowledge/mcp'
import type { V2ApiKeyAuthContext } from '@/lib/api/server/routes/v2-api-key-auth'
import { v2RateLimits } from '@/lib/api/server/routes/v2-json-route'
import { afterResponse } from '@/lib/core/utils/after-response'
import { organizationSearchChatOperation } from '@/lib/knowledge/application/chat-operations'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import {
  callerErrorMessage,
  readOrganizationDocuments,
  searchOrganizationSources,
} from '@/lib/knowledge/application/organization-tools'
import {
  recordOrganizationSearchMcpActivity,
  type SearchMcpActivityInput,
} from '@/lib/knowledge/mcp/activity'
import { registerListMyChatHistoryTool } from '@/lib/knowledge/mcp/chat-history'
import { registerSearchExpertsTool } from '@/lib/knowledge/mcp/experts'
import { registerListMyActivityTool } from '@/lib/knowledge/mcp/my-activity'
import { registerSearchPeopleTool } from '@/lib/knowledge/mcp/people'
import {
  KNOWLEDGE_MCP_READ_ONLY,
  type KnowledgeMcpToolRunner,
  projectResult,
} from '@/lib/knowledge/mcp/tool-runner'
import { toolError } from '@/lib/mcp/tool-result'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('KnowledgeMcp')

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
  /** Registers list_my_activity, which its use case authorizes on every call. */
  listMyActivity?: boolean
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
  const server = new McpServer({ name: 'Sim Search', version: '1.0.0' })

  const execute: KnowledgeMcpToolRunner = async (toolName, operation, toolSignal, run, cost) => {
    const startedAt = performance.now()
    const signal = AbortSignal.any([request.signal, toolSignal])
    let outcome: SearchMcpActivityInput['outcome'] = 'error'
    let resultChars: number | undefined
    try {
      signal.throwIfAborted()
      const limited = await v2RateLimits.publicApi.enforce(request, auth, operation, cost)
      signal.throwIfAborted()
      if (limited) {
        outcome = 'rate_limited'
        return toolError(rateLimitMessage(limited))
      }
      const result = await run(new ResolvedSecretTraceRegistry(), signal, async (more) => {
        if (more <= 0) return undefined
        signal.throwIfAborted()
        const rejected = await v2RateLimits.publicApi.enforce(request, auth, operation, more)
        signal.throwIfAborted()
        if (!rejected) return undefined
        outcome = 'rate_limited'
        return rateLimitMessage(rejected)
      })
      outcome = signal.aborted ? 'cancelled' : result.isError ? 'error' : 'success'
      resultChars = resultCharacters(result)
      return result
    } catch (error) {
      if (signal.aborted) outcome = 'cancelled'
      const message = callerErrorMessage(error)
      if (message) return toolError(message)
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
    }
  }

  /** Only a person has a chat history, activity, or sources to rank experts from; a workspace API key acts for no one. */
  const personal = Boolean(resolvePrincipalSubjectUserId(principal))
  const offersActivity = Boolean(context.listMyActivity) && personal
  /** Points to the other tools for questions search answers poorly, naming only tools this caller has. */
  const routes = [
    offersActivity ? 'your own activity: list_my_activity' : '',
    personal ? 'who knows a topic: search_experts' : '',
    context.searchPeople ? 'colleagues by name/role: search_people' : '',
  ].filter(Boolean)

  server.registerTool(
    'search',
    {
      title: 'Search',
      description: `Search this organization’s sources through their live APIs, within your access and the admin’s source settings. Use source and date filters to narrow results, or nativeQueries for provider queries and pagination. Results carry a passage around their match where the source provides text. Inspect live.accounts for provider status and continuation cursors (a true flag on an account, such as moreBelow, means the live.notes sentence under that key applies to it), and live.guidance for query syntax. Results are candidates, not proof of complete coverage. When a passage does not answer the question, use read_document with the exact returned documentId, and cite citationUrl when available.${routes.length ? ` Other tools: ${routes.join('; ')}.` : ''}`,
      inputSchema: liveSearchMcpSchema,
      annotations: KNOWLEDGE_MCP_READ_ONLY,
    },
    async (input: unknown, extra: { signal: AbortSignal }) =>
      execute('search', knowledgeOperations.search, extra.signal, async (registry, signal) =>
        projectResult(
          await searchOrganizationSources({
            principal,
            organizationId,
            input: liveSearchMcpSchema.parse(input),
            registry,
            signal,
            request,
            surface: 'mcp',
          }),
          registry
        )
      )
  )
  server.registerTool(
    'read_document',
    {
      title: 'Read document',
      description:
        'Read live documents using the exact document IDs returned by search: documentId for one, or documentIds to read several in one call rather than one call each. A link the user shares to a Google Drive, Gmail, Calendar, Slack, Jira, Confluence, GitHub, GitLab, Linear, Notion or Fireflies item reads the same way, without searching for it first. Access and the admin’s source settings are checked again on every read. When a document’s hasMore is true, pass its next.startChunkIndex and next.startOffset with the returned documentId to continue. Cite citationUrl when available.',
      inputSchema: readLiveDocumentMcpSchema,
      annotations: KNOWLEDGE_MCP_READ_ONLY,
    },
    async (raw: unknown, extra: { signal: AbortSignal }) => {
      const parsed = readLiveDocumentMcpSchema.safeParse(raw)
      /** Each document a batched read reads counts against the rate limit. */
      const cost =
        parsed.success && parsed.data.documentIds ? new Set(parsed.data.documentIds).size : 1
      return execute(
        'read_document',
        knowledgeOperations.readDocument,
        extra.signal,
        async (registry, signal) => {
          if (!parsed.success) throw parsed.error
          return projectResult(
            await readOrganizationDocuments({
              principal,
              organizationId,
              input: parsed.data,
              registry,
              signal,
              request,
              surface: 'mcp',
            }),
            registry
          )
        },
        cost
      )
    }
  )

  server.registerTool(
    'chat',
    {
      title: 'Chat',
      description:
        'Ask the Sim Assistant to research a question in your accessible organization sources and write a cited answer. It runs its own multi-step search, so it usually takes 30 to 60 seconds and returns a synthesized answer rather than the sources. To answer a question yourself, use search and read_document, which return sources in seconds; use chat only when the user asks for the Sim Assistant’s answer. Starts a new private conversation and returns its chatId; pass that chatId with the next question to ask a follow-up that builds on the earlier answers. Use source, modifiedAfter, or documentIds to narrow the evidence. It searches the public web only when your sources lack the answer, and makes no source changes.',
      inputSchema: chatSearchMcpSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ query, chatId, ...filters }, extra) =>
      execute('chat', organizationSearchChatOperation, extra.signal, async (registry, signal) => {
        const { organizationSearchChat } = await import('@/lib/knowledge/application/chat')
        const result = await organizationSearchChat.execute({
          principal,
          input: { organizationId, query, chatId, filters, resultSecretRegistry: registry, signal },
        })
        return projectResult(result, registry)
      })
  )

  if (context.searchPeople)
    registerSearchPeopleTool(server, {
      execute,
      principal,
      organizationId,
      request,
      offersExperts: personal,
    })
  if (personal) {
    registerListMyChatHistoryTool(server, { execute, principal, organizationId })
    registerSearchExpertsTool(server, { execute, principal, organizationId, request })
  }
  if (offersActivity)
    registerListMyActivityTool(server, { execute, principal, organizationId, request })

  return server
}
