'use client'

import { ChipLink } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { useParams } from 'next/navigation'
import { type ErrorBoundaryProps, ErrorState } from '@/app/workspace/[workspaceId]/components/error'

export default function SecretDetailError({ error, reset }: ErrorBoundaryProps) {
  const { workspaceId } = useParams<{ workspaceId: string }>()

  return (
    <ErrorState
      error={error}
      reset={reset}
      title="Couldn't load secret"
      loggerName='SecretDetailError'
    >
      <ChipLink href={`/workspace/${workspaceId}/settings/secrets`} leftIcon={ArrowLeft} size='md'>
        Back
      </ChipLink>
    </ErrorState>
  )
}
