'use client'

import { Chip, ChipLink } from '@sim/emcn'
import { useParams } from 'next/navigation'
import { organizationRoutes } from '@/lib/navigation/paths'
import { ErrorShell } from '@/app/workspace/[workspaceId]/components/error'
import { useCanGoBack } from '@/hooks/use-can-go-back'

export default function OrganizationNotFound() {
  const { organizationId } = useParams<{ organizationId?: string }>()
  const homeHref = organizationId ? organizationRoutes(organizationId).home : '/o'

  const canGoBack = useCanGoBack()

  return (
    <ErrorShell
      headingLevel='h1'
      title='Page not found'
      description="This page doesn't exist or has been moved"
    >
      {canGoBack && (
        <Chip size='md' onClick={() => window.history.back()}>
          Back
        </Chip>
      )}
      <ChipLink href={homeHref} variant='primary'>
        Return home
      </ChipLink>
    </ErrorShell>
  )
}
