'use client'

import { useParams } from 'next/navigation'
import { organizationRoutes } from '@/lib/navigation/paths'
import { type ErrorBoundaryProps, ErrorState } from '@/app/workspace/[workspaceId]/components/error'

export default function OrganizationMemberError({ error, reset }: ErrorBoundaryProps) {
  const { organizationId } = useParams<{ organizationId: string }>()

  return (
    <ErrorState
      error={error}
      reset={reset}
      title="Couldn't load member"
      loggerName='OrganizationMemberError'
      backHref={organizationRoutes(organizationId).settingsSection('members')}
    />
  )
}
