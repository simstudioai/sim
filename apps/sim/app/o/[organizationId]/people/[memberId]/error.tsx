'use client'

import { ChipLink } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { useParams } from 'next/navigation'
import { organizationRoutes } from '@/lib/navigation/paths'
import { type ErrorBoundaryProps, ErrorState } from '@/app/workspace/[workspaceId]/components/error'

export default function PersonError({ error, reset }: ErrorBoundaryProps) {
  const { organizationId } = useParams<{ organizationId: string }>()

  return (
    <ErrorState error={error} reset={reset} title="Couldn't load person" loggerName='PersonError'>
      <ChipLink href={organizationRoutes(organizationId).people} leftIcon={ArrowLeft} size='md'>
        Back
      </ChipLink>
    </ErrorState>
  )
}
