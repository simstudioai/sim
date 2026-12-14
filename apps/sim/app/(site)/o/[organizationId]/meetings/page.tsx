import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { isMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { organizationRoutes } from '@/lib/navigation/paths'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import PageLoading from '@/app/(site)/o/[organizationId]/meetings/loading'
import { Meetings } from '@/app/(site)/o/[organizationId]/meetings/meetings'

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
  if (!(await isMeetingsEnabled(organizationId))) notFound()
  return (
    <Suspense fallback={<PageLoading />}>
      <Meetings organizationId={organizationId} />
    </Suspense>
  )
}
