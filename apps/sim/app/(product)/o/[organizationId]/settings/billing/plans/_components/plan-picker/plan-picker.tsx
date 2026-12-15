'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { DataTable } from '@sim/emcn/data-display'
import { EmptyState } from '@sim/emcn/empty-state'
import { FailureNotice, StatusTag } from '@sim/emcn/status'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import {
  DirectoryBack,
  DirectoryHeading,
  DirectoryPage,
} from '@/app/(product)/_components/resource-directory/resource-directory'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { usePlanBilling, usePlanPicker } from '@/app/(product)/_lib/data/plans'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

interface PlanPickerProps {
  organizationId: string
  personal: boolean
  /** Only the organization's admins change its plan; everyone else is told who does. */
  canManage: boolean
  /** The page heading, chosen by the limit that sent the viewer here. */
  header: string
}

/** The organization's plans, reached from Subscription's Explore plans and usage-limit prompts. */
export function PlanPicker({ organizationId, personal, canManage, header }: PlanPickerProps) {
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  return (
    <DirectoryPage>
      <DirectoryBack href={hrefFor(surfaceHref(scope, '/settings/billing'))} />
      {canManage ? (
        <ManagedPlans organizationId={organizationId} personal={personal} header={header} />
      ) : (
        <>
          <DirectoryHeading title={header} />
          <EmptyState
            title='Plans unavailable'
            description='Plans for this organization are managed by its administrators. Contact an organization admin to change its plan.'
          />
        </>
      )}
    </DirectoryPage>
  )
}

function ManagedPlans({ organizationId, personal, header }: Omit<PlanPickerProps, 'canManage'>) {
  const plan = usePlanBilling(organizationId)
  if (plan.status !== 'ready')
    return (
      <>
        <DirectoryHeading title={header} />
        {plan.status === 'error' && <FailureNotice message={plan.message} onRetry={plan.retry} />}
      </>
    )
  return (
    <Plans
      organizationId={organizationId}
      personal={personal}
      billing={plan.billing}
      header={header}
    />
  )
}

interface PlansProps extends Parameters<typeof usePlanPicker>[0] {
  header: string
}

function Plans({ header, ...options }: PlansProps) {
  const [comparing, setComparing] = useState(false)
  const picker = usePlanPicker(options)
  if (picker.unavailable)
    return (
      <>
        <DirectoryHeading title={header} />
        <EmptyState
          title='Plans unavailable'
          description={picker.unavailable.description}
          action={
            picker.unavailable.retry && (
              <Button
                variant='outline'
                disabled={picker.unavailable.retry.pending}
                onClick={picker.unavailable.retry.run}
              >
                {picker.unavailable.retry.pending ? 'Retrying…' : 'Try again'}
              </Button>
            )
          }
        />
      </>
    )
  return (
    <>
      <DirectoryHeading
        title={header}
        action={
          picker.showPlans && (
            <ToggleGroup
              label='Billing period'
              value={picker.annual ? 'annual' : 'monthly'}
              onSelect={(period) => picker.setAnnual(period === 'annual')}
              options={[
                { value: 'monthly', label: 'Monthly' },
                { value: 'annual', label: 'Annual' },
              ]}
            />
          )
        }
      />
      {picker.showPlans && (
        <>
          {picker.plans.map((plan) => (
            <SettingsSection key={plan.id} title={plan.name}>
              <SettingsRow
                label={plan.segment}
                description={[plan.price, plan.priceDetail, plan.discount]
                  .filter(Boolean)
                  .join(' · ')}
              >
                {plan.current && <StatusTag label='Your plan' />}
                {plan.secondary && (
                  <Button size='sm' onClick={plan.secondary.onClick}>
                    {plan.secondary.label}
                  </Button>
                )}
                <Button
                  size='sm'
                  variant={plan.cta.primary ? 'primary' : 'outline'}
                  disabled={plan.cta.disabled}
                  onClick={plan.cta.onClick}
                  aria-label={`${plan.cta.label}: ${plan.name}`}
                >
                  {plan.cta.label}
                </Button>
              </SettingsRow>
              <SettingsRow label={plan.credits} description={plan.refresh} />
              <SettingsRow label='Includes' description={plan.features.join(' · ')} />
            </SettingsSection>
          ))}
          <div>
            <Button size='sm' onClick={() => setComparing((open) => !open)}>
              {comparing ? 'Hide all features' : 'Show all features'}
            </Button>
          </div>
          {comparing &&
            picker.comparison.sections.map((section) => (
              <DataTable
                key={section.title}
                title={section.title}
                columns={[
                  { key: 'label', label: 'Feature', kind: 'text', primary: true },
                  ...picker.comparison.plans.map((plan) => ({
                    key: plan.key,
                    label: plan.label,
                    kind: 'text' as const,
                  })),
                ]}
                rows={section.rows.map((row) => ({
                  id: row.id,
                  values: { label: row.label, ...row.values },
                }))}
              />
            ))}
        </>
      )}
    </>
  )
}
