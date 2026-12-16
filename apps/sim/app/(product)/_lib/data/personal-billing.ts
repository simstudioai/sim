'use client'

import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { getDisplayPlanName } from '@/lib/billing/plan-helpers'
import { toast } from '@/lib/toast/sink'
import { invoiceRows } from '@/app/(product)/_lib/data/billing'
import { queryView } from '@/app/(product)/_lib/shared/query-view'
import { formatCalendarDate } from '@/app/(product)/_lib/shared/time'
import {
  useInvoices,
  useOpenBillingPortal,
  useSubscriptionData,
} from '@/hooks/queries/subscription'

const logger = createLogger('PlatformPersonalBilling')

/**
 * A team member's own subscription, which no organization's Billing shows: the personal plan they
 * kept when they joined a team (set to end with its period) and its invoices. `subscribed` is false
 * when they have none, and the rows stay hidden.
 */
export function usePersonalBilling() {
  const billing = useSubscriptionData()
  const data = billing.data?.data
  const subscribed = data?.isPaid === true
  const invoiceList = useInvoices({ context: 'user', enabled: subscribed })
  const portal = useOpenBillingPortal()
  const periodEnd = data?.periodEnd ? formatCalendarDate(data.periodEnd.slice(0, 10), 'full') : null
  return {
    ...queryView(billing),
    subscribed,
    planTitle: `${getDisplayPlanName(data?.plan)} plan`,
    description:
      data?.cancelAtPeriodEnd && periodEnd
        ? `Your own plan, ending ${periodEnd}`
        : 'Your own plan, billed separately from this organization',
    portalPending: portal.isPending,
    openPortal: () =>
      portal.open({ context: 'user', returnUrl: window.location.href }, (error) => {
        logger.error('Failed to open personal billing portal', { error })
        toast.error("Couldn't open billing portal", {
          description: getErrorMessage(error, 'Please try again in a moment.'),
        })
      }),
    invoices: invoiceRows(invoiceList.data?.invoices ?? [], true),
    invoicesFailed: invoiceList.isError && !invoiceList.data,
    retryInvoices: () => void invoiceList.refetch(),
  }
}
