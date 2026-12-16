import { Suspense } from 'react'
import type { Metadata } from 'next'
import DocumentReviewLoading from '@/app/workspace/[workspaceId]/knowledge/review/loading'
import { DocumentReview } from '@/app/workspace/[workspaceId]/knowledge/review/review'

export const metadata: Metadata = { title: 'Unused documents' }

interface DocumentReviewPageProps {
  params: Promise<{ workspaceId: string }>
}

export default async function DocumentReviewPage({ params }: DocumentReviewPageProps) {
  const { workspaceId } = await params
  return (
    <Suspense fallback={<DocumentReviewLoading />}>
      <DocumentReview workspaceId={workspaceId} />
    </Suspense>
  )
}
