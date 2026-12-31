import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import type { z } from 'zod'
import {
  liveSearchMcpDefaultTopK,
  type liveSearchMcpSchema,
  type readLiveDocumentMcpSchema,
} from '@/lib/api/contracts/knowledge/mcp'
import type { WorkspaceKnowledgeSearchData } from '@/lib/api/contracts/mothership-assistant-tools'
import { ContentDeliveryUnobservedError } from '@/lib/core/application/content-delivery'
import {
  asOrchestrationError,
  messageForOrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import { KnowledgeUsageLimitExceededError } from '@/lib/knowledge/application/billing'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import {
  createLiveReadBatch,
  LIVE_DATE_ORDER_MESSAGE,
  LIVE_MORE_RANKED_BELOW_MESSAGE,
  LIVE_NO_PERSON_FILTER_MESSAGE,
  LIVE_NOT_STARTED_MESSAGE,
  LIVE_OVER_ACCOUNT_LIMIT_MESSAGE,
  type LiveKnowledgeSearchData,
  readLiveDocument,
  searchLiveKnowledge,
} from '@/lib/knowledge/live/application'
import { separateMessages } from '@/lib/knowledge/live/pages'
import { LiveReadError } from '@/lib/knowledge/live/read-error'
import { shareReadBudget } from '@/lib/knowledge/search/read-budget'
import type { MemberActivitySurface } from '@/lib/organizations/member-activity/record'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('OrganizationSearchTools')
/** Provider reads one read_document call runs at once, however many documents it names. */
const READ_DOCUMENT_CONCURRENCY = 5

/**
 * The organization Search tools every surface shares: the Search MCP server and the Organization
 * Search workflow block call these with their own principal, so a tool name returns the same
 * result shape wherever it is called.
 */
interface OrganizationToolCall<I> {
  principal: Principal
  organizationId: string
  input: I
  registry: ResolvedSecretTraceRegistry
  signal: AbortSignal
  request?: OrchestrationRequestContext
  /** Who is calling, for the use cases' diagnostics. */
  surface: 'mcp' | 'api' | 'workflow'
}

/**
 * The adoption a tool call's searches count toward: a Search MCP or API call is its person's use, and
 * a workflow's search is the workflow's, so it counts nothing.
 */
export function organizationToolActivitySurface(
  surface: OrganizationToolCall<unknown>['surface']
): MemberActivitySurface | undefined {
  if (surface === 'workflow') return undefined
  return surface === 'mcp' ? 'search_mcp' : 'api'
}

/**
 * The message a caller may see for an expected failure, or undefined for an unclassified one: a
 * provider read failure or a spent usage limit says what to do next, and a classified domain
 * failure its own message, except an internal one, which never shows its detail.
 */
export function callerErrorMessage(error: unknown): string | undefined {
  if (
    error instanceof LiveReadError ||
    error instanceof ContentDeliveryUnobservedError ||
    error instanceof KnowledgeUsageLimitExceededError
  )
    return error.message
  const classified = asOrchestrationError(error)
  if (!classified) return undefined
  return messageForOrchestrationError(
    { error: classified.message, errorCode: classified.code },
    'Internal server error'
  )
}

interface SourceRow {
  documentName: string | null
  sourceUrl: string | null
  sourceModifiedAt?: string | null
  sourceDate?: string | null
  sourceContainerName?: string
}

/**
 * A document's title, link and dates, each sent once: every turn of the client's conversation
 * re-reads them. `sourceModifiedAt` repeats `sourceDate` except where the date is an event start,
 * and a Slack message is titled by its channel, so each is kept only when it says something else.
 */
function sourceFacts(row: SourceRow) {
  const { documentName: title, sourceModifiedAt, sourceDate, sourceContainerName } = row
  const modifiedDiffers =
    sourceModifiedAt && (!sourceDate || Date.parse(sourceModifiedAt) !== Date.parse(sourceDate))
  return {
    title,
    citationUrl: row.sourceUrl,
    ...(modifiedDiffers ? { sourceModifiedAt } : {}),
    sourceDate: sourceDate ?? null,
    ...(sourceContainerName && sourceContainerName !== title ? { sourceContainerName } : {}),
  }
}

/**
 * Account status sentences that repeat across `live.accounts`, keyed by the flag that marks an
 * entry carrying one. The search result states each sentence once in `live.notes` under its flag.
 */
const LIVE_ACCOUNT_NOTES = {
  moreBelow: LIVE_MORE_RANKED_BELOW_MESSAGE,
  dateOrderPartial: LIVE_DATE_ORDER_MESSAGE,
  notSearchedByDeadline: LIVE_NOT_STARTED_MESSAGE,
  notSearchedOverLimit: LIVE_OVER_ACCOUNT_LIMIT_MESSAGE,
  notFilteredByPerson: LIVE_NO_PERSON_FILTER_MESSAGE,
}

/**
 * Live coverage with each repeated status sentence moved to `live.notes` and flagged on the
 * entries that carried it. A reconnect entry for a provider with no connection has no account ID
 * and is named by its provider, so it sends neither. `backend` is always `live` here.
 */
function projectLiveCoverage(live: NonNullable<WorkspaceKnowledgeSearchData['live']>) {
  const notes: Record<string, string> = {}
  const accounts = live.accounts.map((entry) => {
    const { accountId, displayName, message, ...status } = entry
    const { found, rest: remaining } = separateMessages(message, LIVE_ACCOUNT_NOTES)
    const flags: Record<string, true> = {}
    for (const flag of found) {
      flags[flag] = true
      notes[flag] = LIVE_ACCOUNT_NOTES[flag]
    }
    return {
      ...(accountId ? { accountId } : {}),
      ...(accountId || displayName !== entry.provider ? { displayName } : {}),
      ...status,
      ...(remaining === undefined ? {} : { message: remaining }),
      ...flags,
    }
  })
  return {
    ...(Object.keys(notes).length ? { notes } : {}),
    accounts,
    guidance: live.guidance,
  }
}

/**
 * A search result's retrieval status, without the timed-out legs a live search never has, and why
 * nothing was searched when the caller has no connected source.
 */
function projectRetrieval({ timedOutLegs, ...retrieval }: LiveKnowledgeSearchData['retrieval']) {
  return timedOutLegs.length ? { ...retrieval, timedOutLegs } : retrieval
}

/** One read_document result in the shape the tool returns it. */
function projectReadResult(result: Awaited<ReturnType<typeof readLiveDocument.execute>>) {
  const {
    knowledgeBaseId: _knowledgeBaseId,
    knowledgeBaseName: _name,
    documentName: _documentName,
    sourceUrl: _sourceUrl,
    sourceModifiedAt: _sourceModifiedAt,
    sourceContainerName: _sourceContainerName,
    ...document
  } = result
  return { ...document, ...sourceFacts(result) }
}

/** `search`: the organization's sources through their live APIs, as the caller. */
export async function searchOrganizationSources({
  principal,
  organizationId,
  input,
  registry,
  signal,
  request,
  surface,
}: OrganizationToolCall<z.output<typeof liveSearchMcpSchema>>) {
  const { query, topK, nativeQueries, involving, ...filters } = input
  const result = await searchLiveKnowledge.execute({
    principal,
    input: {
      surface,
      activitySurface: organizationToolActivitySurface(surface),
      organizationId,
      query,
      topK: topK ?? liveSearchMcpDefaultTopK(input),
      nativeQueries,
      involving,
      filters,
      resultSecretRegistry: registry,
      signal,
    },
    request,
  })
  return {
    results: result.results.map((row) => ({
      documentId: row.documentId,
      ...sourceFacts(row),
      sourceContainerUrl: row.sourceContainerUrl,
      ...(row.author ? { author: row.author } : {}),
      ...(row.queryIndexes ? { queryIndexes: row.queryIndexes } : {}),
      connectorType: row.connectorType,
      ...(row.content && row.content !== row.documentName ? { content: row.content } : {}),
    })),
    retrieval: projectRetrieval(result.retrieval),
    ...(result.live ? { live: projectLiveCoverage(result.live) } : {}),
  }
}

/**
 * `read_document`: one document, or several read together where one unreadable document leaves
 * the others and is reported in its place.
 */
export async function readOrganizationDocuments({
  principal,
  organizationId,
  input,
  registry,
  signal,
  request,
  surface,
}: OrganizationToolCall<z.output<typeof readLiveDocumentMcpSchema>>) {
  const { documentId, documentIds, ...options } = input
  const batch = documentId ? undefined : createLiveReadBatch()
  const read = (id: string) =>
    readLiveDocument.execute({
      principal,
      input: {
        ...options,
        surface,
        batch,
        documentId: id,
        organizationId,
        scaledWindow: true,
        resultSecretRegistry: registry,
        signal,
      },
      request,
    })
  if (documentId) return projectReadResult(await read(documentId))
  const documents = await mapWithConcurrency(
    [...new Set(documentIds)],
    READ_DOCUMENT_CONCURRENCY,
    async (id) => {
      try {
        return projectReadResult(await read(id))
      } catch (error) {
        signal.throwIfAborted()
        const message = callerErrorMessage(error)
        if (message)
          logger.info('Batched organization read returned an error', {
            operation: knowledgeOperations.readDocument.id,
            reason: message,
          })
        else
          logger.error('Batched organization read failed', {
            operation: knowledgeOperations.readDocument.id,
            error,
          })
        return {
          documentId: id,
          error: message ?? 'Unable to read this document. Please try again.',
        }
      }
    }
  )
  return { documents: shareReadBudget(documents) }
}
