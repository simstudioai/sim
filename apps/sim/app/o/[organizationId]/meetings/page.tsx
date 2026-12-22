import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { organizationRoutes } from '@/lib/navigation/paths'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import PageLoading from '@/app/o/[organizationId]/meetings/loading'
import { Meetings } from '@/app/o/[organizationId]/meetings/meetings'

export const metadata: Metadata = { title: 'Meetings' }

interface MeetingsPageProps {
  params: Promise<{ organizationId: string }>
}

export default async function MeetingsPage({ params }: MeetingsPageProps) {
  const { organizationId } = await params
  const session = await getSession()
  if (!session?.user)
    redirect(
      buildAuthCrossLink('/login', {
        callbackUrl: organizationRoutes(organizationId).meetings,
        isInviteFlow: false,
      })
    )
  const context = await getOrganizationSurfaceContext(organizationId, session.user.id)
  if (!context?.meetingsAvailable) notFound()
  return (
    <Suspense fallback={<PageLoading />}>
      <Meetings organizationId={organizationId} />
    </Suspense>
  )
}
