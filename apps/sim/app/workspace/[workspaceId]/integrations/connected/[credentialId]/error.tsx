'use client'

import { useParams } from 'next/navigation'
import { type ErrorBoundaryProps, ErrorState } from '@/app/workspace/[workspaceId]/components/error'

export default function ConnectedAccountError({ error, reset }: ErrorBoundaryProps) {
  const { workspaceId } = useParams<{ workspaceId: string }>()

  return (
    <ErrorState
      error={error}
      reset={reset}
      title="Couldn't load account"
      loggerName='ConnectedAccountError'
      backHref={`/workspace/${workspaceId}/integrations`}
    />
  )
}
