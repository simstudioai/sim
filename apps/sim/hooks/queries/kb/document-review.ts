import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  keepReviewedDocumentsContract,
  listArchivedDocumentReviewContract,
  listDocumentReviewContract,
  removeReviewedDocumentsContract,
  restoreReviewedDocumentsContract,
} from '@/lib/api/contracts/knowledge/document-review'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'

const documentReviewKeys = {
  all: ['document-review'] as const,
  lists: () => [...documentReviewKeys.all, 'list'] as const,
  awaiting: (workspaceId: string) =>
    [...documentReviewKeys.lists(), workspaceId, 'awaiting'] as const,
  archived: (workspaceId: string) =>
    [...documentReviewKeys.lists(), workspaceId, 'archived'] as const,
}

const DOCUMENT_REVIEW_STALE_TIME = 60 * 1000

/** The documents awaiting the viewer's answer, a page at a time. */
export function useDocumentReview(workspaceId: string) {
  return useInfiniteQuery({
    queryKey: documentReviewKeys.awaiting(workspaceId),
    queryFn: ({ pageParam, signal }) =>
      requestJson(listDocumentReviewContract, {
        params: { id: workspaceId },
        query: pageParam ? { cursor: pageParam } : {},
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: DOCUMENT_REVIEW_STALE_TIME,
  })
}

/** The documents the review archived that the viewer may restore, a page at a time. */
export function useArchivedDocumentReview(workspaceId: string) {
  return useInfiniteQuery({
    queryKey: documentReviewKeys.archived(workspaceId),
    queryFn: ({ pageParam, signal }) =>
      requestJson(listArchivedDocumentReviewContract, {
        params: { id: workspaceId },
        query: pageParam ? { cursor: pageParam } : {},
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: DOCUMENT_REVIEW_STALE_TIME,
  })
}

const ANSWER_CONTRACTS = {
  keep: keepReviewedDocumentsContract,
  remove: removeReviewedDocumentsContract,
  restore: restoreReviewedDocumentsContract,
} as const

export type DocumentReviewAnswer = keyof typeof ANSWER_CONTRACTS

interface AnswerDocumentReviewVariables {
  workspaceId: string
  knowledgeBaseId: string
  answer: DocumentReviewAnswer
  documentIds: string[]
}

/** Keep, Remove or Restore. Remove and Restore change what the document's knowledge base lists and search finds. */
export function useAnswerDocumentReview() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ workspaceId, answer, documentIds }: AnswerDocumentReviewVariables) =>
      requestJson(ANSWER_CONTRACTS[answer], {
        params: { id: workspaceId },
        body: { documentIds },
      }),
    onSuccess: async (_data, { workspaceId, knowledgeBaseId, answer }) => {
      await Promise.all([
        ...(answer === 'restore'
          ? []
          : [
              queryClient.invalidateQueries({ queryKey: documentReviewKeys.awaiting(workspaceId) }),
            ]),
        ...(answer === 'keep'
          ? []
          : [
              queryClient.invalidateQueries({ queryKey: documentReviewKeys.archived(workspaceId) }),
              queryClient.invalidateQueries({
                queryKey: knowledgeKeys.documentLists(knowledgeBaseId),
              }),
              queryClient.invalidateQueries({
                queryKey: knowledgeKeys.documentDetails(knowledgeBaseId),
              }),
              queryClient.invalidateQueries({
                queryKey: knowledgeKeys.detail(knowledgeBaseId),
                exact: true,
              }),
              queryClient.invalidateQueries({ queryKey: knowledgeKeys.countedLists() }),
              queryClient.invalidateQueries({ queryKey: knowledgeKeys.searches() }),
            ]),
      ])
    },
  })
}
