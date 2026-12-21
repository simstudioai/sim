import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { meetingParams } from '@/lib/api/contracts/meetings'
import { getSession } from '@/lib/auth'
import { isMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { organizationRoutes } from '@/lib/navigation/paths'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import PageLoading from '@/app/o/[organizationId]/meetings/[meetingId]/loading'
import { MeetingPage } from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-page'

export const metadata: Metadata = { title: 'Meeting' }

interface MeetingRouteProps {
  params: Promise<{ organizationId: string; meetingId: string }>
}

export default async function MeetingRoute({ params }: MeetingRouteProps) {
  const { organizationId, meetingId } = await params
  if (!meetingParams.shape.meetingId.safeParse(meetingId).success) notFound()
  const session = await getSession()
  if (!session?.user)
    redirect(
      buildAuthCrossLink('/login', {
        callbackUrl: organizationRoutes(organizationId).meeting(meetingId),
        isInviteFlow: false,
      })
    )
  if (!(await isMeetingsEnabled(organizationId))) notFound()
  return (
    <Suspense fallback={<PageLoading />}>
      <MeetingPage key={meetingId} organizationId={organizationId} meetingId={meetingId} />
    </Suspense>
  )
}
