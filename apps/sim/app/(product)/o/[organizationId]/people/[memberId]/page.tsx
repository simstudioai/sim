import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'

export const metadata: Metadata = { title: 'People' }

/** The gate is per-request; a build must not freeze the answer. */
export const dynamic = 'force-dynamic'

/** A person's profile is blank until People's design pass, as the People page is. */
export default async function Page() {
  if (resolvePlatformMode() !== 'live') notFound()
  const { requirePeopleAccess } = await import(
    '@/app/(product)/o/[organizationId]/people/_components/people-access'
  )
  await requirePeopleAccess()
  return null
}
