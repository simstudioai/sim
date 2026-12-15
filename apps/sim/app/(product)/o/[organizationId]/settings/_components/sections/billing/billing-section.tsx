import { HydrationBoundary } from '@tanstack/react-query'
import { redirect } from 'next/navigation'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'
import { BillingView } from '@/app/(product)/o/[organizationId]/settings/_components/sections/billing/billing-view'
import { CreditUsage } from '@/app/(product)/o/[organizationId]/settings/_components/sections/billing/credit-usage'

export default async function BillingSection({
  organization,
  fixture,
  subpath,
}: SettingsSectionProps) {
  if (subpath[0] === 'credit-usage') {
    // Credit usage is a personal organization's own; a team reads its usage in Insights.
    if (!organization.settingsFeatures.personal)
      redirect(surfaceHref(organization, '/settings/billing'))
    return <CreditUsage />
  }
  if (fixture) return <BillingView organization={organization} />
  const { prefetchBillingSummary } = await import('@/app/(product)/_lib/data/prefetch-billing')
  return (
    <HydrationBoundary state={await prefetchBillingSummary(organization.organization.id)}>
      <BillingView organization={organization} />
    </HydrationBoundary>
  )
}
