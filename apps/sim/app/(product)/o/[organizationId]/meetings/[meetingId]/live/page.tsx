import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'

export const metadata: Metadata = { title: 'Meeting' }

/** The gate is per-request; a build must not freeze the answer. */
export const dynamic = 'force-dynamic'

/**
 * The floating window Sim Desktop opens beside a call it is recording. The product shell draws it
 * without its chrome (`isMeetingWindowPath`); anywhere but that window it sends the reader to the
 * meeting's page.
 */
export default async function Page({ params }: ProductPageProps<{ meetingId: string }>) {
  if (resolvePlatformMode() !== 'live') notFound()
  const [{ requireMeetingsAccess }, { MeetingWindow }, { meetingId }] = await Promise.all([
    import('@/app/(product)/o/[organizationId]/meetings/_components/meetings-access'),
    import('@/app/(product)/o/[organizationId]/meetings/_components/meeting-window/meeting-window'),
    params,
  ])
  const organization = await requireMeetingsAccess()
  if (!organization) return null
  return (
    <MeetingWindow
      key={meetingId}
      organizationId={organization.organization.id}
      meetingId={meetingId}
    />
  )
}
