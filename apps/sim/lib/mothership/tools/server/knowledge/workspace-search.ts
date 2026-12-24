import { createLogger } from '@sim/logger'
import { z } from 'zod'
import {
  readDocumentInputSchema,
  searchWorkspaceInputSchema,
} from '@/lib/api/contracts/mothership-assistant-tools'
import { getValidationErrorMessage } from '@/lib/api/server/validation'
import { logFailureOnce, markFailureKind } from '@/lib/core/errors/failure-log'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { EmbeddingConfigurationError } from '@/lib/embeddings/configuration-error'
import { connectorDisplayName } from '@/lib/knowledge/connectors/search-connectors'
import { readLiveDocument, searchLiveKnowledge } from '@/lib/knowledge/live/application'
import { parseDocumentLinks } from '@/lib/knowledge/live/links'
import { LiveReadError } from '@/lib/knowledge/live/read-error'
import { SearchDeadlineError } from '@/lib/knowledge/search/budget'
import { liveCitationId } from '@/lib/knowledge/search/citation'
import { withSearchDiagnostics } from '@/lib/knowledge/search/diagnostics'
import { intersectWorkspaceSearchFilters } from '@/lib/knowledge/search/filters'
import {
  executeCopilotKnowledgeUseCase,
  executeCopilotOrganizationKnowledgeUseCase,
  messageForCopilotKnowledgeError,
  requireCopilotKnowledgeScope,
} from '@/lib/mothership/application/execute-knowledge-use-case'
import type { BaseServerTool, ServerToolContext } from '@/lib/mothership/tools/server/base-tool'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'

const logger = createLogger('WorkspaceSearchTool')

const CITATION_INSTRUCTION =
  'Cite the evidence you use as <source>{"id":"<citationId>"}</source>. Use only IDs returned by these tools with a non-null citationUrl.' +
  ' When referring to a Slack conversation, link the returned sourceContainerName to its sourceContainerUrl when available.'

/** Parses the tool's arguments as the asker's; stored data failing to parse further down stays Sim's. */
function parseToolInput<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw markFailureKind(parsed.error, 'user')
  return parsed.data
}

/**
 * Attributes a refusal the asker can fix (a link, account, permission or argument Search cannot
 * use) to them, so it logs at info. A {@link LiveReadError}, deadline or anything else stays
 * unattributed: those also cover Sim's own admission, budget and unexplained errors.
 */
function attributeKnowledgeFailure(error: unknown): unknown {
  return error instanceof OrchestrationError &&
    error.code !== 'internal' &&
    error.code !== 'unavailable'
    ? markFailureKind(error, 'user')
    : error
}

export const searchWorkspaceServerTool: BaseServerTool = {
  name: 'search_workspace',
  inputSchema: searchWorkspaceInputSchema,
  async execute(raw, context?: ServerToolContext) {
    return withSearchDiagnostics(
      {
        surface: context?.searchSurface ?? 'copilot',
        operation: 'search_workspace',
        toolCallId: context?.toolCallId,
        executionId: context?.executionId,
      },
      async () => {
        try {
          const scope = requireCopilotKnowledgeScope(context)
          const { query, topK, nativeQueries, involving, ...requestedFilters } = parseToolInput(
            searchWorkspaceInputSchema,
            raw
          )
          const registry = context?.resolvedSecretTraceRegistry
          if (!registry) throw new Error('Knowledge result provenance is unavailable')
          const projected = projectResolvedSecretModelContent(query, registry)
          if (!projected.safe || typeof projected.value !== 'string') {
            return {
              success: false,
              message: 'Search query contains protected content. Rephrase the query.',
            }
          }
          const safeQuery = projected.value
          const input = {
            query: safeQuery,
            topK,
            allowPartialResults: true,
            filters: intersectWorkspaceSearchFilters(requestedFilters, context?.assistantSearch),
            surface: context?.searchSurface ?? 'copilot',
            resultSecretRegistry: registry,
            signal: context?.abortSignal,
          } as const
          const nativeProjection = projectResolvedSecretModelContent(nativeQueries ?? [], registry)
          if (!nativeProjection.safe)
            return {
              success: false,
              message: 'Native queries contain protected content. Rephrase them.',
            }
          const liveInput = {
            ...input,
            activitySurface: context?.memberActivitySurface,
            involving,
            nativeQueries: searchWorkspaceInputSchema.shape.nativeQueries.parse(
              nativeQueries ? nativeProjection.value : undefined
            ),
          }
          const data =
            scope.kind === 'organization'
              ? await executeCopilotOrganizationKnowledgeUseCase(context, searchLiveKnowledge, {
                  ...liveInput,
                  organizationId: scope.organizationId,
                })
              : await executeCopilotKnowledgeUseCase(context, searchLiveKnowledge, {
                  ...liveInput,
                  workspaceId: scope.workspaceId,
                })
          /** Every searched account reports a status, so none means no account could serve it. */
          const nothingSearched =
            data.live?.accounts.length === 0 &&
            data.results.length === 0 &&
            data.retrieval.status === 'partial'
          return {
            success: true,
            message: nothingSearched
              ? 'Nothing was searched: no connected account can serve this search, so it says nothing about what exists. Follow the first line of live.guidance instead of retrying the same search.'
              : `${data.retrieval.status === 'partial' ? 'Search coverage is incomplete. Continue with a more specific query or source filter; these results cannot establish absence or completeness. ' : ''}Found ${data.results.length} live results. Read a documentId when its passage does not answer the question or more context is needed. ${CITATION_INSTRUCTION}`,
            data: {
              ...data,
              results: data.results.map((item) => ({
                ...item,
                siteName: connectorDisplayName(item.connectorType ?? ''),
                citationId: liveCitationId(item.documentId),
                citationUrl: item.sourceUrl ?? item.sourceContainerUrl ?? null,
              })),
            },
          }
        } catch (error) {
          logFailureOnce(logger, 'Workspace search failed', attributeKnowledgeFailure(error), {
            metadata: { error },
          })
          return {
            success: false,
            retryable: error instanceof SearchDeadlineError,
            ...(error instanceof EmbeddingConfigurationError
              ? { capability: error.capability, reason: error.reason, recovery: error.recovery }
              : {}),
            message:
              error instanceof SearchDeadlineError
                ? error.message
                : error instanceof z.ZodError
                  ? getValidationErrorMessage(error, 'Invalid search arguments')
                  : messageForCopilotKnowledgeError(error),
          }
        }
      }
    )
  },
}

export const readDocumentServerTool: BaseServerTool = {
  name: 'read_document',
  inputSchema: readDocumentInputSchema,
  async execute(raw, context?: ServerToolContext) {
    return withSearchDiagnostics(
      {
        surface: context?.searchSurface ?? 'copilot',
        toolCallId: context?.toolCallId,
        executionId: context?.executionId,
        operation: 'read_document',
      },
      async () => {
        try {
          const scope = requireCopilotKnowledgeScope(context)
          const input = parseToolInput(readDocumentInputSchema, raw)
          const registry = context?.resolvedSecretTraceRegistry
          if (!registry) throw new Error('Knowledge result provenance is unavailable')
          /** A pasted link names no document ID until it resolves, so only the selected scope filters it. */
          const liveInput = {
            ...input,
            filters: intersectWorkspaceSearchFilters(
              parseDocumentLinks(input.documentId) ? {} : { documentIds: [input.documentId] },
              context?.assistantSearch
            ),
            resultSecretRegistry: registry,
            signal: context?.abortSignal,
          }
          const data =
            scope.kind === 'organization'
              ? await executeCopilotOrganizationKnowledgeUseCase(context, readLiveDocument, {
                  ...liveInput,
                  organizationId: scope.organizationId,
                })
              : await executeCopilotKnowledgeUseCase(context, readLiveDocument, {
                  ...liveInput,
                  workspaceId: scope.workspaceId,
                })
          return {
            success: true,
            message: CITATION_INSTRUCTION,
            data: {
              ...data,
              citationId: liveCitationId(data.documentId),
              citationUrl: data.sourceUrl ?? data.sourceContainerUrl ?? null,
            },
          }
        } catch (error) {
          logFailureOnce(logger, 'Document read failed', attributeKnowledgeFailure(error), {
            metadata: { error },
          })
          if (error instanceof LiveReadError)
            return {
              success: false,
              retryable: error.retryable,
              ...(error.retryAfterSeconds ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
              message: error.message,
            }
          return {
            success: false,
            retryable: false,
            message:
              error instanceof z.ZodError
                ? 'Invalid document arguments'
                : messageForCopilotKnowledgeError(error),
          }
        }
      }
    )
  },
}
