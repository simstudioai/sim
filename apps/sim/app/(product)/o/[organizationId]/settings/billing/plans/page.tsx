import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'

export const metadata: Metadata = { title: 'Plans' }

/** Rendered per request: a build must never prerender a viewer's page. */
export const dynamic = 'force-dynamic'

export default async function Page({ searchParams }: ProductPageProps<{ organizationId: string }>) {
  if (resolvePlatformMode() !== 'live') notFound()
  const [query, { resolvePlansEntry }, { PlanPicker }] = await Promise.all([
    searchParams,
    import('@/app/(product)/_lib/data/plans-entry'),
    import(
      '@/app/(product)/o/[organizationId]/settings/billing/plans/_components/plan-picker/plan-picker'
    ),
  ])
  const entry = await resolvePlansEntry(query)
  return (
    entry && (
      <PlanPicker
        organizationId={entry.organizationId}
        personal={entry.personal}
        canManage={entry.canManage}
        header={entry.header}
      />
    )
  )
}
