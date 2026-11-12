import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'
import { PersonProfile } from '@/app/(product)/o/[organizationId]/people/_components/person/person'

export const metadata: Metadata = { title: 'People' }

export default async function Page({
  params,
}: ProductPageProps<{ organizationId: string; memberId: string }>) {
  if (resolvePlatformMode() !== 'live') notFound()
  const { requirePeopleAccess } = await import(
    '@/app/(product)/o/[organizationId]/people/_components/people-access'
  )
  const organization = await requirePeopleAccess()
  if (!organization) return null
  const { memberId } = await params
  return <PersonProfile organizationId={organization.organization.id} memberId={memberId} />
}
