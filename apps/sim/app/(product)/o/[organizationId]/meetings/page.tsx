import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'

export const metadata: Metadata = { title: 'Meetings' }

/** The gate is per-request; a build must not freeze the answer. */
export const dynamic = 'force-dynamic'

/** Meetings: those the viewer recorded, those shared with them, and those they deleted. */
export default async function Page() {
  if (resolvePlatformMode() !== 'live') notFound()
  const [{ requireMeetingsAccess }, { MeetingsPage }] = await Promise.all([
    import('@/app/(product)/o/[organizationId]/meetings/_components/meetings-access'),
    import('@/app/(product)/o/[organizationId]/meetings/_components/meetings-page/meetings-page'),
  ])
  const organization = await requireMeetingsAccess()
  if (!organization) return null
  return <MeetingsPage organizationId={organization.organization.id} />
}
