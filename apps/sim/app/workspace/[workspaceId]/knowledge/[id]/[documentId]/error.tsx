'use client'

import { useParams } from 'next/navigation'
import { type ErrorBoundaryProps, ErrorState } from '@/app/workspace/[workspaceId]/components/error'

export default function DocumentError({ error, reset }: ErrorBoundaryProps) {
  const { workspaceId, id } = useParams<{ workspaceId: string; id: string }>()

  return (
    <ErrorState
      error={error}
      reset={reset}
      title="Couldn't load document"
      loggerName='DocumentError'
      backHref={`/workspace/${workspaceId}/knowledge/${id}`}
    />
  )
}
