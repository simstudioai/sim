'use client'

import { Button } from '@sim/emcn/button'
import { FailureNotice } from '@sim/emcn/status'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { usePersonalBilling } from '@/app/(product)/_lib/data/personal-billing'
import { InvoiceList } from '@/app/(product)/o/[organizationId]/settings/_components/sections/billing/invoice-list'

/**
 * A team member's own subscription and its invoices, shown only while they have one. A personal
 * organization's owner manages theirs in the organization's Subscription instead.
 */
export function PersonalBilling() {
  const billing = usePersonalBilling()
  if (billing.status === 'error')
    return <FailureNotice message='Couldn’t load your personal plan.' onRetry={billing.retry} />
  if (!billing.subscribed) return null
  return (
    <>
      <SettingsSection title='Personal billing'>
        <SettingsRow label={billing.planTitle} description={billing.description}>
          <Button size='sm' disabled={billing.portalPending} onClick={billing.openPortal}>
            Manage in Stripe
          </Button>
        </SettingsRow>
      </SettingsSection>
      <InvoiceList
        title='Personal invoices'
        invoices={billing.invoices}
        failed={billing.invoicesFailed}
        retry={billing.retryInvoices}
      />
    </>
  )
}
