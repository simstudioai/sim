'use client'

import { ChipLink } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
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
    >
      <ChipLink href={`/workspace/${workspaceId}/knowledge`} leftIcon={ArrowLeft} size='md'>
        Back
      </ChipLink>
    </ErrorState>
  )
}
