'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Input } from '@sim/emcn/field/inputs'
import { Icon } from '@sim/emcn/icon'
import { FailureNotice } from '@sim/emcn/status'
import Link from 'next/link'
import {
  BooleanRow,
  SavedSettingsSection,
} from '@/app/(product)/_components/settings-parts/saved-settings'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { ResourceList } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSection,
  SettingsSurface,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { SwitchRow } from '@/app/(product)/_components/settings-parts/switch-row'
import { useBillingSection, useUsageLimitField } from '@/app/(product)/_lib/data/billing'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'
import { AwsMarketplaceSubscription } from '@/app/(product)/o/[organizationId]/settings/_components/sections/billing/aws-marketplace'
import {
  CreditUsage,
  CreditUsageGlance,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/billing/credit-usage'
import {
  type SponsorshipChoice,
  SponsorshipDialogs,
  SponsorshipNotice,
  SponsorshipRows,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/billing/sponsorship'

const ON_DEMAND_LABEL = 'Allow usage to go past included usage'
const ON_DEMAND_LOCKED =
  'Stays on while usage is above your plan’s included amount, at the latest until your billing period resets'

function UsageLimit(props: Parameters<typeof useUsageLimitField>[0]) {
  const field = useUsageLimitField(props)
  return (
    <SettingsSection title='Usage limit'>
      <SettingsRow
        label='Monthly limit, in credits'
        description='Max usage per month; 1,000 credits = $5'
        field
      >
        <Input
          label='Monthly limit, in credits'
          inputMode='numeric'
          value={field.value}
          placeholder={field.placeholder}
          disabled={field.disabled}
          onChange={field.change}
        />
      </SettingsRow>
    </SettingsSection>
  )
}

export function BillingView({
  organization,
  subpath,
}: Pick<SettingsSectionProps, 'organization' | 'subpath'>) {
  const billing = useBillingSection(organization)
  const [sponsorshipChoice, setSponsorshipChoice] = useState<SponsorshipChoice | null>(null)
  const [confirmingPaidPlan, setConfirmingPaidPlan] = useState(false)
  const creditUsage = subpath[0] === 'credit-usage'
  if (billing.status === 'pending') return creditUsage ? null : <SettingsPageHeader />
  if (billing.status === 'error')
    return (
      <>
        <SettingsPageHeader />
        <FailureNotice message={billing.error} onRetry={billing.retry} />
      </>
    )
  if (creditUsage) return <CreditUsage available={billing.showCreditUsage} />
  const sponsorship = billing.sponsorship.details
  const weeklyRefresh = billing.weeklyRefresh && (
    <SettingsRow label='Weekly refresh' description='Credits your plan adds back each week'>
      <span data-type='T043'>{billing.weeklyRefresh}</span>
    </SettingsRow>
  )
  return (
    <>
      <SettingsPageHeader />
      <SettingsSurface>
        <SettingsRow
          label={billing.planTitle}
          description={billing.priceText}
          leading={<Icon name='I138' />}
        >
          {billing.showExplorePlans && (
            <Button
              href={billing.explorePlansHref ? billing.explorePlansHref : undefined}
              size='sm'
              disabled={!billing.explorePlansHref}
              disabledReason={billing.explorePlansDisabledReason}
            >
              {billing.explorePlansLabel}
            </Button>
          )}
        </SettingsRow>
      </SettingsSurface>
      {sponsorship && <SponsorshipNotice details={sponsorship} onChoose={setSponsorshipChoice} />}
      {billing.showUsageLimit && (
        <UsageLimit
          current={billing.usageLimit.current}
          minimum={billing.usageLimit.minimum}
          canEdit={billing.usageLimit.canEdit}
          organizationId={billing.usageLimit.organizationId}
          personal={billing.usageLimit.personal}
        />
      )}
      {billing.showOnDemand && (
        <SettingsSection title='Enable on-demand usage'>
          <SwitchRow
            label={ON_DEMAND_LABEL}
            description={
              billing.onDemand.locked
                ? ON_DEMAND_LOCKED
                : 'Keep running past your plan’s included usage, billed as you go'
            }
            checked={billing.onDemand.locked || billing.onDemand.active}
            disabled={billing.onDemand.disabled}
            onCheckedChange={() => void billing.onDemand.toggle()}
          />
        </SettingsSection>
      )}
      {billing.showUsageNotifications && (
        <SavedSettingsSection title='Usage notifications'>
          <BooleanRow
            setting='billingUsageNotificationsEnabled'
            label='Email me when I reach 80% usage'
            description='Sent when usage reaches 80% of the monthly limit'
          />
        </SavedSettingsSection>
      )}
      {billing.showSubscription && (
        <SettingsSection title='Subscription'>
          {billing.sponsored ? (
            <SponsorshipRows sponsorship={billing.sponsorship} onChoose={setSponsorshipChoice}>
              {weeklyRefresh}
            </SponsorshipRows>
          ) : (
            <>
              {billing.periodEnd && (
                <SettingsRow
                  label={billing.periodEndLabel}
                  description='When your current billing period ends'
                >
                  <span data-type='T043'>{billing.periodEnd}</span>
                </SettingsRow>
              )}
              {billing.canStartPaidPlan && (
                <SettingsRow
                  label='Start paying today'
                  description='End your free trial early and keep your plan'
                >
                  <Button size='sm' onClick={() => setConfirmingPaidPlan(true)}>
                    Start paid plan
                  </Button>
                </SettingsRow>
              )}
              {weeklyRefresh}
            </>
          )}
          {billing.enterprisePayment?.failed && (
            <FailureNotice
              message='Couldn’t load how this contract pays.'
              retrying={billing.enterprisePayment.retrying}
              onRetry={billing.enterprisePayment.retry}
            />
          )}
          {billing.enterprisePayment && !billing.enterprisePayment.failed && (
            <SettingsRow label='Payment method' description={billing.enterprisePayment.description}>
              {billing.enterprisePayment.canManage && (
                <Button
                  size='sm'
                  variant={billing.enterprisePayment.promptAutoPay ? 'primary' : 'default'}
                  disabled={billing.enterprisePayment.actionDisabled}
                  onClick={billing.enterprisePayment.setUp}
                >
                  {billing.enterprisePayment.actionLabel}
                </Button>
              )}
            </SettingsRow>
          )}
          {billing.showPortal && (
            <SettingsRow
              label={billing.paymentMethodLabel}
              description='Update your card and billing details, and see every invoice, in Stripe'
            >
              <Button
                size='sm'
                variant={billing.paymentProblem ? 'primary' : 'default'}
                disabled={!billing.canOpenPortal || billing.portalPending}
                onClick={billing.openPortal}
              >
                Manage in Stripe
              </Button>
            </SettingsRow>
          )}
          {billing.showCancellation && (
            <SettingsRow
              label={billing.cancelled ? 'Subscription canceled' : 'Cancel subscription'}
              description={
                billing.cancelled
                  ? 'Restore it to keep your plan after this period'
                  : 'Your plan stays active until the period ends'
              }
            >
              {billing.cancelled ? (
                <Button
                  variant='primary'
                  size='sm'
                  disabled={!billing.canManage}
                  onClick={() => void billing.restore()}
                >
                  Restore
                </Button>
              ) : (
                <Button
                  variant='destructive'
                  size='sm'
                  disabled={!billing.canManage}
                  onClick={() => void billing.cancel()}
                >
                  Cancel
                </Button>
              )}
            </SettingsRow>
          )}
        </SettingsSection>
      )}
      {billing.seatRows && (
        <SettingsSection title='Seats'>
          {billing.seatRows.map((row) => (
            <SettingsRow key={row.label} label={row.label} description={row.description}>
              <span data-type='T043'>{row.value}</span>
            </SettingsRow>
          ))}
        </SettingsSection>
      )}
      {!billing.personal && (
        <AwsMarketplaceSubscription
          organizationId={organization.organization.id}
          title='AWS Marketplace subscription'
        />
      )}
      <AwsMarketplaceSubscription
        organizationId={null}
        title='AWS Marketplace subscription on your account'
      />
      {billing.invoicesFailed && (
        <FailureNotice message='Couldn’t load invoices.' onRetry={billing.retryInvoices} />
      )}
      {billing.invoices.length > 0 && (
        <SettingsSection title='Invoices'>
          <ResourceList>
            {billing.invoices.map((invoice) =>
              invoice.url ? (
                <ActivityRow
                  key={invoice.id}
                  title={invoice.date}
                  detail={`${invoice.amount} · ${invoice.description}`}
                  textMetadata={invoice.statusLabel}
                  density='comfortable'
                  render={<Link href={invoice.url} target='_blank' rel='noopener noreferrer' />}
                />
              ) : (
                <ActivityRow
                  key={invoice.id}
                  title={invoice.date}
                  detail={`${invoice.amount} · ${invoice.description}`}
                  textMetadata={invoice.statusLabel}
                  density='comfortable'
                  readOnly
                />
              )
            )}
          </ResourceList>
        </SettingsSection>
      )}
      {billing.showCreditUsage && <CreditUsageGlance />}
      {sponsorship && (
        <SponsorshipDialogs
          details={sponsorship}
          choice={sponsorshipChoice}
          onClose={() => setSponsorshipChoice(null)}
        />
      )}
      <AlertDialog
        target={confirmingPaidPlan}
        onClose={() => setConfirmingPaidPlan(false)}
        title='Start paid plan'
        description='Your free trial ends now and your card is charged for the plan today'
        confirmLabel='Start paid plan'
        pendingLabel='Starting…'
        safe
        onConfirm={billing.startPaidPlan}
      />
    </>
  )
}
