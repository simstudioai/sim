'use client'

import { useParams } from 'next/navigation'
import { type ErrorBoundaryProps, ErrorState } from '@/app/workspace/[workspaceId]/components/error'

export default function KnowledgeBaseError({ error, reset }: ErrorBoundaryProps) {
  const { workspaceId } = useParams<{ workspaceId: string }>()

  return (
    <ErrorState
      error={error}
      reset={reset}
      title="Couldn't load knowledge base"
      loggerName='KnowledgeBaseError'
      backHref={`/workspace/${workspaceId}/knowledge`}
    />
  )
}
