import type { ReviewDocumentData } from '@/lib/api/contracts/knowledge/document-review'

/** The wire form of a review document, shared by the awaiting and archived lists. */
export function presentReviewDocument(doc: {
  id: string
  filename: string
  knowledgeBaseId: string
  knowledgeBaseName: string
  date: Date | null
}): ReviewDocumentData {
  return {
    id: doc.id,
    filename: doc.filename,
    knowledgeBaseId: doc.knowledgeBaseId,
    knowledgeBaseName: doc.knowledgeBaseName,
    date: doc.date?.toISOString() ?? null,
  }
}
