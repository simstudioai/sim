'use client'

import { Chip, ChipLink } from '@sim/emcn'
import { useParams, useRouter } from 'next/navigation'
import { organizationRoutes } from '@/lib/navigation/paths'
import { ErrorShell } from '@/app/workspace/[workspaceId]/components/error'

export default function OrganizationNotFound() {
  const router = useRouter()
  const { organizationId } = useParams<{ organizationId?: string }>()
  const homeHref = organizationId ? organizationRoutes(organizationId).home : '/o'

  return (
    <ErrorShell
      headingLevel='h1'
      title='Page not found'
      description="It may be in a workspace you can't access; ask an admin for access"
    >
      <Chip variant='border-shadow' onClick={() => router.back()}>
        Back
      </Chip>
      <ChipLink href={homeHref} variant='primary'>
        Return home
      </ChipLink>
    </ErrorShell>
  )
}
