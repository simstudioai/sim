import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'

export const metadata: Metadata = { title: 'Meeting' }

/** The gate is per-request; a build must not freeze the answer. */
export const dynamic = 'force-dynamic'

/** A meeting: its summary, its transcript and the viewer's chat about it. */
export default async function Page({ params }: ProductPageProps<{ meetingId: string }>) {
  if (resolvePlatformMode() !== 'live') notFound()
  const [{ requireMeetingsAccess }, { MeetingPage }, { meetingId }] = await Promise.all([
    import('@/app/(product)/o/[organizationId]/meetings/_components/meetings-access'),
    import('@/app/(product)/o/[organizationId]/meetings/_components/meeting-page/meeting-page'),
    params,
  ])
  const organization = await requireMeetingsAccess()
  if (!organization) return null
  return (
    <MeetingPage
      key={meetingId}
      organizationId={organization.organization.id}
      meetingId={meetingId}
    />
  )
}
