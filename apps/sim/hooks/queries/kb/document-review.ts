import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  type DocumentReviewList,
  keepReviewedDocumentsContract,
  listDocumentReviewContract,
  removeReviewedDocumentsContract,
  restoreReviewedDocumentsContract,
} from '@/lib/api/contracts/knowledge/document-review'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'

export const documentReviewKeys = {
  all: ['document-review'] as const,
  lists: () => [...documentReviewKeys.all, 'list'] as const,
  list: (workspaceId?: string) => [...documentReviewKeys.lists(), workspaceId ?? ''] as const,
}

export const DOCUMENT_REVIEW_STALE_TIME = 60 * 1000

async function fetchDocumentReview(
  workspaceId: string,
  signal?: AbortSignal
): Promise<DocumentReviewList> {
  return requestJson(listDocumentReviewContract, { params: { id: workspaceId }, signal })
}

/** The documents awaiting the viewer's answer, and those the review archived. */
export function useDocumentReview(workspaceId?: string) {
  return useQuery({
    queryKey: documentReviewKeys.list(workspaceId),
    queryFn: ({ signal }) => fetchDocumentReview(workspaceId as string, signal),
    enabled: Boolean(workspaceId),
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
  answer: DocumentReviewAnswer
  documentIds: string[]
}

/** Keep, Remove or Restore. Remove and Restore change what every knowledge base lists. */
export function useAnswerDocumentReview() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ workspaceId, answer, documentIds }: AnswerDocumentReviewVariables) =>
      requestJson(ANSWER_CONTRACTS[answer], {
        params: { id: workspaceId },
        body: { documentIds },
      }),
    onSuccess: (_data, { workspaceId, answer }) => {
      queryClient.invalidateQueries({ queryKey: documentReviewKeys.list(workspaceId) })
      if (answer !== 'keep') {
        queryClient.invalidateQueries({ queryKey: knowledgeKeys.details() })
        queryClient.invalidateQueries({ queryKey: knowledgeKeys.countedLists() })
      }
    },
  })
}
