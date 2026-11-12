import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'
import { PeoplePage } from '@/app/(product)/o/[organizationId]/people/_components/people-page/people-page'

export const metadata: Metadata = { title: 'People' }

/** The gate is per-request; a build must not freeze the answer. */
export const dynamic = 'force-dynamic'

export default async function Page() {
  if (resolvePlatformMode() !== 'live') notFound()
  const { requirePeopleAccess } = await import(
    '@/app/(product)/o/[organizationId]/people/_components/people-access'
  )
  const organization = await requirePeopleAccess()
  if (!organization) return null
  return <PeoplePage organizationId={organization.organization.id} />
}
