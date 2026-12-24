import type { Metadata } from 'next'
import { DocumentReview } from '@/app/workspace/[workspaceId]/knowledge/review/review'

export const metadata: Metadata = { title: 'Unused documents' }

interface DocumentReviewPageProps {
  params: Promise<{ workspaceId: string }>
}

export default async function DocumentReviewPage({ params }: DocumentReviewPageProps) {
  const { workspaceId } = await params
  return <DocumentReview workspaceId={workspaceId} />
}
