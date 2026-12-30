'use client'

import { ChipLink } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { useParams } from 'next/navigation'
import { type ErrorBoundaryProps, ErrorState } from '@/app/workspace/[workspaceId]/components/error'

export default function TableError({ error, reset }: ErrorBoundaryProps) {
  const { workspaceId } = useParams<{ workspaceId: string }>()

  return (
    <ErrorState error={error} reset={reset} title="Couldn't load table" loggerName='TableError'>
      <ChipLink href={`/workspace/${workspaceId}/tables`} leftIcon={ArrowLeft} size='md'>
        Back
      </ChipLink>
    </ErrorState>
  )
}
