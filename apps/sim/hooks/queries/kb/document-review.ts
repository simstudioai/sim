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

const documentReviewKeys = {
  all: ['document-review'] as const,
  lists: () => [...documentReviewKeys.all, 'list'] as const,
  list: (workspaceId: string) => [...documentReviewKeys.lists(), workspaceId] as const,
}

const DOCUMENT_REVIEW_STALE_TIME = 60 * 1000

async function fetchDocumentReview(
  workspaceId: string,
  signal?: AbortSignal
): Promise<DocumentReviewList> {
  return requestJson(listDocumentReviewContract, { params: { id: workspaceId }, signal })
}

/** The documents awaiting the viewer's answer, and those the review archived. */
export function useDocumentReview(workspaceId: string) {
  return useQuery({
    queryKey: documentReviewKeys.list(workspaceId),
    queryFn: ({ signal }) => fetchDocumentReview(workspaceId, signal),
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
        queryClient.invalidateQueries({ queryKey: documentReviewKeys.list(workspaceId) }),
        ...(answer === 'keep'
          ? []
          : [
              queryClient.invalidateQueries({
                queryKey: knowledgeKeys.documentLists(knowledgeBaseId),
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
