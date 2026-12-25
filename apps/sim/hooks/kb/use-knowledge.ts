import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  getUserFacingErrorMessage,
  isBlockingQueryError,
  isNotFoundRead,
} from '@/lib/api/client/errors'
import type { DocumentSortField, SortOrder } from '@/lib/knowledge/documents/types'
import type { ChunkData, DocumentData } from '@/lib/knowledge/types'
import {
  type DocumentTagFilter,
  type KnowledgeChunksResponse,
  type KnowledgeDocumentsResponse,
  serializeChunkParams,
  serializeDocumentParams,
  useDocumentQuery,
  useKnowledgeBaseQuery,
  useKnowledgeBasesQuery,
  useKnowledgeChunksQuery,
  useKnowledgeDocumentsQuery,
} from '@/hooks/queries/kb/knowledge'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'

const DEFAULT_PAGE_SIZE = 50

/**
 * Hook to fetch and manage a single knowledge base
 * Uses React Query as single source of truth
 */
export function useKnowledgeBase(id: string) {
  const queryClient = useQueryClient()
  const query = useKnowledgeBaseQuery(id)

  const refresh = useCallback(async () => {
    await queryClient.invalidateQueries({
      queryKey: knowledgeKeys.detail(id),
    })
  }, [queryClient, id])

  const blocked = isBlockingQueryError(query)

  return {
    knowledgeBase: (blocked ? undefined : query.data) ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    isNotFound: isNotFoundRead(query),
    refresh,
  }
}

/**
 * Hook to fetch and manage a single document
 * Uses React Query as single source of truth
 */
export function useDocument(knowledgeBaseId: string, documentId: string) {
  const query = useDocumentQuery(knowledgeBaseId, documentId)
  const blocked = isBlockingQueryError(query)

  return {
    document: (blocked ? undefined : query.data) ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    isNotFound: isNotFoundRead(query),
    refetch: query.refetch,
  }
}

/** Stable identity so an absent page does not re-fire callers' document effects. */
const EMPTY_DOCUMENTS: DocumentData[] = []

/**
 * Whether any of these documents is still being indexed: `pending` or `processing`, and not
 * reported stalled by the server, which nothing will move on.
 *
 * Exported so a caller driving its own poll cadence reads the same rule this
 * hook does rather than repeating the status literals.
 */
export function hasProcessingDocuments(
  documents: Pick<DocumentData, 'processingStatus' | 'processingStalled'>[]
) {
  return documents.some(
    (doc) =>
      !doc.processingStalled &&
      (doc.processingStatus === 'pending' || doc.processingStatus === 'processing')
  )
}

/**
 * Hook to fetch and manage documents for a knowledge base
 * Uses React Query as single source of truth
 */
export function useKnowledgeBaseDocuments(
  knowledgeBaseId: string,
  options?: {
    search?: string
    limit?: number
    offset?: number
    sortBy?: DocumentSortField
    sortOrder?: SortOrder
    enabled?: boolean
    refetchInterval?:
      number | false | ((data: KnowledgeDocumentsResponse | undefined) => number | false)
    enabledFilter?: 'all' | 'enabled' | 'disabled'
    tagFilters?: DocumentTagFilter[]
  }
) {
  const queryClient = useQueryClient()
  const requestLimit = options?.limit ?? DEFAULT_PAGE_SIZE
  const requestOffset = options?.offset ?? 0
  const enabledFilter = options?.enabledFilter ?? 'all'
  const tagFilters = options?.tagFilters
  const paramsKey = serializeDocumentParams({
    knowledgeBaseId,
    limit: requestLimit,
    offset: requestOffset,
    search: options?.search,
    sortBy: options?.sortBy,
    sortOrder: options?.sortOrder,
    enabledFilter,
    tagFilters,
  })

  const userRefetchInterval = options?.refetchInterval
  const refetchIntervalFn =
    typeof userRefetchInterval === 'function'
      ? (query: { state: { data?: KnowledgeDocumentsResponse } }) =>
          userRefetchInterval(query.state.data)
      : userRefetchInterval

  const query = useKnowledgeDocumentsQuery(
    {
      knowledgeBaseId,
      limit: requestLimit,
      offset: requestOffset,
      search: options?.search,
      sortBy: options?.sortBy,
      sortOrder: options?.sortOrder,
      enabledFilter,
      tagFilters,
    },
    {
      enabled: (options?.enabled ?? true) && Boolean(knowledgeBaseId),
      refetchInterval: refetchIntervalFn,
    }
  )

  const blocked = isBlockingQueryError(query)
  const data = blocked ? undefined : query.data
  const documents = data?.documents ?? EMPTY_DOCUMENTS
  const pagination = data?.pagination ?? {
    total: 0,
    limit: requestLimit,
    offset: requestOffset,
    hasMore: false,
  }

  const refreshDocuments = useCallback(async () => {
    await queryClient.invalidateQueries({
      queryKey: knowledgeKeys.documents(knowledgeBaseId, paramsKey),
    })
  }, [queryClient, knowledgeBaseId, paramsKey])

  const updateDocument = (documentId: string, updates: Partial<DocumentData>) => {
    queryClient.setQueryData<KnowledgeDocumentsResponse>(
      knowledgeKeys.documents(knowledgeBaseId, paramsKey),
      (previous) => {
        if (!previous) return previous
        return {
          ...previous,
          documents: previous.documents.map((doc) =>
            doc.id === documentId ? { ...doc, ...updates } : doc
          ),
        }
      }
    )
  }

  return {
    documents,
    pagination,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isPlaceholderData: query.isPlaceholderData,
    error: query.error,
    isBlocked: blocked,
    refreshDocuments,
    updateDocument,
  }
}

/**
 * Hook to fetch and manage knowledge bases list
 * Uses React Query as single source of truth
 */
export function useKnowledgeBasesList(workspaceId?: string, options?: { includeCounts?: boolean }) {
  const query = useKnowledgeBasesQuery(workspaceId, options)
  const blocked = isBlockingQueryError(query)

  return {
    knowledgeBases: (blocked ? undefined : query.data) ?? [],
    isBlocked: blocked,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isPlaceholderData: query.isPlaceholderData,
    error: query.error
      ? getUserFacingErrorMessage(query.error, "Couldn't load knowledge bases")
      : null,
    refetch: query.refetch,
  }
}

/**
 * Hook to manage chunks for a specific document
 * Uses React Query as single source of truth
 */
export function useDocumentChunks(
  knowledgeBaseId: string,
  documentId: string,
  page = 1,
  search = '',
  enabledFilter: 'all' | 'enabled' | 'disabled' = 'all',
  sortBy?: 'chunkIndex' | 'tokenCount' | 'enabled',
  sortOrder?: 'asc' | 'desc'
) {
  const queryClient = useQueryClient()

  const currentPage = Math.max(1, page)
  const offset = (currentPage - 1) * DEFAULT_PAGE_SIZE

  const chunkQuery = useKnowledgeChunksQuery(
    {
      knowledgeBaseId,
      documentId,
      limit: DEFAULT_PAGE_SIZE,
      offset,
      search: search || undefined,
      enabledFilter,
      sortBy,
      sortOrder,
    },
    {
      enabled: Boolean(knowledgeBaseId && documentId),
    }
  )

  const chunksBlocked = isBlockingQueryError(chunkQuery)
  const chunkData = chunksBlocked ? undefined : chunkQuery.data
  const chunks = chunkData?.chunks ?? []
  const pagination = chunkData?.pagination ?? {
    total: 0,
    limit: DEFAULT_PAGE_SIZE,
    offset: 0,
    hasMore: false,
  }
  const totalPages = Math.max(1, Math.ceil(pagination.total / DEFAULT_PAGE_SIZE))
  const hasNextPage = currentPage < totalPages
  const hasPrevPage = currentPage > 1

  const updateChunk = useCallback(
    (chunkId: string, updates: Partial<ChunkData>) => {
      const paramsKey = serializeChunkParams({
        knowledgeBaseId,
        documentId,
        limit: DEFAULT_PAGE_SIZE,
        offset,
        search: search || undefined,
        enabledFilter,
        sortBy,
        sortOrder,
      })
      queryClient.setQueryData<KnowledgeChunksResponse>(
        knowledgeKeys.chunks(knowledgeBaseId, documentId, paramsKey),
        (previous) => {
          if (!previous) return previous
          return {
            ...previous,
            chunks: previous.chunks.map((chunk) =>
              chunk.id === chunkId ? { ...chunk, ...updates } : chunk
            ),
          }
        }
      )
    },
    [knowledgeBaseId, documentId, offset, search, enabledFilter, sortBy, sortOrder, queryClient]
  )

  return {
    chunks,
    isLoading: chunkQuery.isLoading,
    isPlaceholderData: chunkQuery.isPlaceholderData,
    isFetching: chunkQuery.isFetching,
    error: chunkQuery.error,
    isBlocked: chunksBlocked,
    refetch: chunkQuery.refetch,
    currentPage,
    totalPages,
    hasNextPage,
    hasPrevPage,
    updateChunk,
  }
}
