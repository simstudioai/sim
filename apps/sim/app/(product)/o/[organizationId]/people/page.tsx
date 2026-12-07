import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'

export const metadata: Metadata = { title: 'People' }

/** The gate is per-request; a build must not freeze the answer. */
export const dynamic = 'force-dynamic'

/** People is the organization's org chart, on the rule the navigation uses to list it. */
export default async function Page() {
  if (resolvePlatformMode() !== 'live') notFound()
  const [{ requirePeopleAccess }, { PeoplePage }] = await Promise.all([
    import('@/app/(product)/o/[organizationId]/people/_components/people-access'),
    import('@/app/(product)/o/[organizationId]/people/_components/people-page/people-page'),
  ])
  const organization = await requirePeopleAccess()
  if (!organization) return null
  return <PeoplePage organizationId={organization.organization.id} />
}
