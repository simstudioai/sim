import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'

export const metadata: Metadata = { title: 'People' }

/** The gate is per-request; a build must not freeze the answer. */
export const dynamic = 'force-dynamic'

/** A person's profile, behind the same rule as the People page. */
export default async function Page({ params }: ProductPageProps<{ memberId: string }>) {
  if (resolvePlatformMode() !== 'live') notFound()
  const [{ requirePeopleAccess }, { PersonProfile }, { memberId }] = await Promise.all([
    import('@/app/(product)/o/[organizationId]/people/_components/people-access'),
    import('@/app/(product)/o/[organizationId]/people/_components/person-profile/person-profile'),
    params,
  ])
  const organization = await requirePeopleAccess()
  if (!organization) return null
  return <PersonProfile organizationId={organization.organization.id} memberId={memberId} />
}
