'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { DataTable } from '@sim/emcn/data-display'
import { EmptyState } from '@sim/emcn/empty-state'
import { FailureNotice, StatusTag } from '@sim/emcn/status'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import { useRouter } from 'next/navigation'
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
import { usePlanHost, usePlanPicker } from '@/app/(product)/_lib/data/plans'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

interface PlanPickerProps {
  organizationId: string
  /** The page heading, chosen by the limit that sent the viewer here. */
  header: string
}

/** The organization's plans, reached from Billing's Explore plans and from usage-limit prompts. */
export function PlanPicker({ organizationId, header }: PlanPickerProps) {
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const billingHref = hrefFor(surfaceHref(scope, '/settings/billing'))
  const host = usePlanHost(organizationId)
  return (
    <DirectoryPage>
      <DirectoryBack href={billingHref} />
      {host.status === 'ready' ? (
        <Plans header={header} billingHref={billingHref} host={host} />
      ) : (
        <>
          <DirectoryHeading title={header} />
          {host.status === 'error' && <FailureNotice message={host.message} onRetry={host.retry} />}
          {host.status === 'none' && (
            <EmptyState
              title='Plans unavailable'
              description='This organization has no workspace to bill yet.'
            />
          )}
        </>
      )}
    </DirectoryPage>
  )
}

interface PlansProps {
  header: string
  billingHref: string
  host: Extract<ReturnType<typeof usePlanHost>, { status: 'ready' }>
}

function Plans({ header, billingHref, host }: PlansProps) {
  const router = useRouter()
  const [comparing, setComparing] = useState(false)
  const picker = usePlanPicker({
    hostContext: host.hostContext,
    workspaceId: host.workspaceId,
    onLeave: () => router.replace(billingHref),
  })
  if (picker.hidden) return null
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
