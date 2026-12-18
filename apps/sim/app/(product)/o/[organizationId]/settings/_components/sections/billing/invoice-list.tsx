'use client'

import { ActivityRow } from '@sim/emcn/activity-row'
import { FailureNotice } from '@sim/emcn/status'
import Link from 'next/link'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import type { invoiceRows } from '@/app/(product)/_lib/data/billing'

interface InvoiceListProps {
  title: string
  invoices: ReturnType<typeof invoiceRows>
  failed: boolean
  retry: () => void
}

/** Invoices, each opening its Stripe page when it has one; nothing while there are none. */
export function InvoiceList({ title, invoices, failed, retry }: InvoiceListProps) {
  if (failed) return <FailureNotice message='Couldn’t load invoices.' onRetry={retry} />
  if (invoices.length === 0) return null
  return (
    <SettingsList title={title} empty='No invoices yet'>
      {invoices.map((invoice) =>
        invoice.url ? (
          <ActivityRow
            key={invoice.id}
            density='comfortable'
            title={invoice.date}
            detail={`${invoice.amount} · ${invoice.description}`}
            textMetadata={invoice.statusLabel}
            render={<Link href={invoice.url} target='_blank' rel='noopener noreferrer' />}
          />
        ) : (
          <ActivityRow
            key={invoice.id}
            density='comfortable'
            title={invoice.date}
            detail={`${invoice.amount} · ${invoice.description}`}
            textMetadata={invoice.statusLabel}
            readOnly
          />
        )
      )}
    </SettingsList>
  )
}
