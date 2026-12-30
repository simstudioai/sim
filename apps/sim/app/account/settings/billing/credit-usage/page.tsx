import { Suspense } from 'react'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getAccountSettingsHref } from '@/components/settings/navigation'
import { SettingsDetailLoading } from '@/components/settings/settings-detail-loading'
import { getSession } from '@/lib/auth'
import { getHighestPriorityPersonalSubscription } from '@/lib/billing/core/plan'
import { isEnterprise } from '@/lib/billing/plan-helpers'
import { isBillingEnabled } from '@/lib/core/config/env-flags'
import { CreditUsageView } from '@/app/workspace/[workspaceId]/settings/billing/credit-usage/credit-usage-view'

export const metadata: Metadata = {
  title: 'Credit usage - Account settings',
}

export default async function AccountCreditUsagePage() {
  const session = await getSession()
  if (!session?.user) redirect('/login')
  if (!isBillingEnabled) redirect(getAccountSettingsHref('general'))

  const subscription = await getHighestPriorityPersonalSubscription(session.user.id)
  if (isEnterprise(subscription?.plan)) redirect(getAccountSettingsHref('billing'))

  return (
    <Suspense
      fallback={
        <SettingsDetailLoading backHref={getAccountSettingsHref('billing')} title='Credit usage' />
      }
    >
      <CreditUsageView />
    </Suspense>
  )
}
