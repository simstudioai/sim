import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'

export const metadata: Metadata = { title: 'People' }

/** The gate is per-request; a build must not freeze the answer. */
export const dynamic = 'force-dynamic'

/**
 * People is blank until its design pass: the route, its access gate and the people data layer stay,
 * and the page renders nothing (Emir, 2026-11-12: "Delete all the UI for now and keep the logic").
 */
export default async function Page() {
  if (resolvePlatformMode() !== 'live') notFound()
  const { requirePeopleAccess } = await import(
    '@/app/(product)/o/[organizationId]/people/_components/people-access'
  )
  await requirePeopleAccess()
  return null
}
