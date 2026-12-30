'use client'

import { ChipLink } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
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
    >
      <ChipLink href={`/workspace/${workspaceId}/knowledge/${id}`} leftIcon={ArrowLeft} size='md'>
        Back
      </ChipLink>
    </ErrorState>
  )
}
