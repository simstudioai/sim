'use client'

import { Chip, ChipLink } from '@sim/emcn'
import { useParams, useRouter } from 'next/navigation'
import { ErrorShell } from '@/app/workspace/[workspaceId]/components/error'

export default function WorkspaceNotFound() {
  const router = useRouter()
  const { workspaceId } = useParams<{ workspaceId?: string }>()
  const homeHref = workspaceId ? `/workspace/${workspaceId}` : '/'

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
