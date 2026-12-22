'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { Tabs } from '@sim/emcn/tabs'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { ActionRow, DetailHeader } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  exportUsageCsv,
  type UsageBreakdownDimension,
  useUsageBreakdown,
  useUsageOverview,
  useUsageView,
} from '@/app/(product)/_lib/data/usage'
import {
  OVERVIEW_TAB,
  SECTION_LABELS,
  topRows,
  USAGE_TABS,
} from '@/app/(product)/_lib/shared/usage'
import { DefaultMemberLimitModal } from '@/app/(product)/o/[organizationId]/settings/_components/section-parts/default-member-limit-modal'
import {
  type CreditsTarget,
  ManageCreditsModal,
} from '@/app/(product)/o/[organizationId]/settings/_components/section-parts/manage-credits-modal'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'
import {
  ActivityOverview,
  ActivityPanel,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/usage/activity'
import { AdoptionPanel } from '@/app/(product)/o/[organizationId]/settings/_components/sections/usage/adoption'
import { PeriodPicker } from '@/app/(product)/o/[organizationId]/settings/_components/sections/usage/period-picker'
import { UsageConsumers } from '@/app/(product)/o/[organizationId]/settings/_components/sections/usage/usage-consumers'
import { UsageCredits } from '@/app/(product)/o/[organizationId]/settings/_components/sections/usage/usage-credits'
import { UsageCalendar } from '@/app/(product)/o/[organizationId]/settings/_components/sections/usage/usage-heatmap'
import styles from '@/app/(product)/o/[organizationId]/settings/_components/sections/usage/usage-section.module.css'

export function UsageMonitoring({ organization }: Pick<SettingsSectionProps, 'organization'>) {
  const organizationId = organization.organization.id
  const { hosted, features } = organization.deployment
  const view = useUsageView()
  const { window, tab, workspace, expanded, startDate, endDate, periodLabel, setState } = view
  const [exporting, setExporting] = useState(false)
  const [creditsTarget, setCreditsTarget] = useState<CreditsTarget | null>(null)
  const [defaultLimitOpen, setDefaultLimitOpen] = useState(false)

  const isOverview = tab === OVERVIEW_TAB
  const isWorkspaceSelected = tab === 'workspace' && Boolean(workspace)
  /** Member credit caps are enforced only on hosted deployments. */
  const canManageCredits = tab === 'member' && hosted
  /** Hosted enforces member caps; a personal organization has no usage section to set one in. */
  const canSetDefaultLimit = hosted
  const overview = useUsageOverview(organizationId, window, { enabled: isOverview })
  /** The full page resolves an id selected from an expanded list. */
  const workspaceList = useUsageBreakdown(organizationId, window, 'workspace', {
    enabled: isWorkspaceSelected,
    expanded: true,
  })
  const workspaceName = workspaceList.data?.rows.find((row) => row.id === workspace)?.label
  /** A dead id falls back to the Workspaces tab, once the list can actually say it is dead. */
  const isWorkspaceDetail =
    isWorkspaceSelected &&
    (workspaceList.loading || workspaceList.failed || workspaceName !== undefined)
  /** Overview, Activity and Adoption draw no ranked list of their own; the value is never fetched. */
  const drawsOwnPanel = isOverview || tab === 'activity' || tab === 'adoption'
  const dimension: UsageBreakdownDimension = isWorkspaceDetail
    ? 'workflow'
    : drawsOwnPanel
      ? 'member'
      : (tab as UsageBreakdownDimension)
  const isExpanded = (target: UsageBreakdownDimension) => expanded.includes(target)
  const expandOther = (target: UsageBreakdownDimension) =>
    isExpanded(target) ? undefined : () => void setState({ expanded: [...expanded, target] })
  const breakdown = useUsageBreakdown(organizationId, window, dimension, {
    enabled: !drawsOwnPanel,
    expanded: isExpanded(dimension),
    workspaceId: isWorkspaceDetail && workspace ? workspace : undefined,
  })
  const workspaceOverview = useUsageOverview(organizationId, window, {
    enabled: isWorkspaceDetail,
    workspaceId: workspace ?? undefined,
  })
  const models = useUsageBreakdown(organizationId, window, 'model', { enabled: isOverview })

  if (isWorkspaceDetail && workspace) {
    return (
      <>
        <DetailHeader
          title={workspaceName ?? 'Workspace usage'}
          onBack={() => void setState({ workspace: null, expanded: null })}
        >
          {(hosted || features.auditLogs) && (
            <Button iconLeft='I030' href={view.auditLogsHref(workspace)}>
              Open logs
            </Button>
          )}
        </DetailHeader>
        <UsageCredits label={periodLabel} overview={workspaceOverview} />
        <UsageCalendar
          organizationId={organizationId}
          timezone={window.timezone}
          workspaceId={workspace}
        />
        <UsageConsumers
          title={SECTION_LABELS.workflow}
          dimension='workflow'
          list={breakdown}
          onExpandOther={expandOther('workflow')}
        />
        <ActivityOverview organizationId={organizationId} window={window} workspaceId={workspace} />
      </>
    )
  }

  const body = isOverview ? (
    <>
      <UsageCredits label={periodLabel} overview={overview} />
      <UsageCalendar organizationId={organizationId} timezone={window.timezone} />
      <div className={styles.cards}>
        <UsageConsumers
          title='Top models'
          dimension='model'
          list={{ ...models, data: topRows(models.data) }}
          control={
            <Button iconLeft='I030' size='sm' onClick={() => view.selectTab('model')}>
              View all
            </Button>
          }
        />
        <UsageConsumers
          title='Top members'
          dimension='member'
          list={{ ...overview, data: overview.data?.members }}
          control={
            <Button iconLeft='I030' size='sm' onClick={() => view.selectTab('member')}>
              View all
            </Button>
          }
        />
      </div>
      <ActivityOverview organizationId={organizationId} window={window} />
    </>
  ) : tab === 'activity' ? (
    <ActivityPanel organizationId={organizationId} />
  ) : tab === 'adoption' ? (
    <AdoptionPanel organizationId={organizationId} />
  ) : (
    <UsageConsumers
      title={SECTION_LABELS[dimension]}
      dimension={dimension}
      list={breakdown}
      onExpandOther={expandOther(dimension)}
      onSelectRow={
        tab === 'workspace'
          ? (row) => void setState({ workspace: row.id, expanded: null }, { history: 'push' })
          : undefined
      }
      onManageCredits={
        canManageCredits
          ? (row) => row.id && setCreditsTarget({ userId: row.id, name: row.label })
          : undefined
      }
    />
  )

  return (
    <>
      <SettingsPageHeader />
      <Tabs
        label='Insights views'
        current={tab}
        onSelect={(id) => {
          const next = USAGE_TABS.find((option) => option.value === id)
          if (next) view.selectTab(next.value)
        }}
        actions={
          <PeriodPicker
            options={view.periodOptions}
            value={view.currentPeriod}
            customValue={view.customPeriod}
            range={startDate && endDate ? { start: startDate, end: endDate } : null}
            onPreset={view.selectPeriod}
            onRange={view.applyRange}
          />
        }
        items={USAGE_TABS.map((option) => ({
          id: option.value,
          label: option.label,
          content:
            option.value === tab ? (
              <div className={styles.panel}>
                {body}
                <PageOverflow>
                  <ActionRow>
                    {canSetDefaultLimit && (
                      <Button iconLeft='I138' onClick={() => setDefaultLimitOpen(true)}>
                        Default member limit
                      </Button>
                    )}
                    <Button iconLeft='I030' href={view.eventsHref}>
                      All events
                    </Button>
                    <Button
                      iconLeft='I049'
                      disabled={exporting}
                      onClick={async () => {
                        setExporting(true)
                        try {
                          await exportUsageCsv(
                            organizationId,
                            window,
                            tab === 'adoption' ? 'adoption' : 'usage'
                          )
                        } finally {
                          setExporting(false)
                        }
                      }}
                    >
                      Export
                    </Button>
                  </ActionRow>
                </PageOverflow>
              </div>
            ) : null,
        }))}
      />
      {canManageCredits && creditsTarget && (
        <ManageCreditsModal
          key={creditsTarget.userId}
          member={creditsTarget}
          onClose={() => setCreditsTarget(null)}
        />
      )}
      {canSetDefaultLimit && defaultLimitOpen && (
        <DefaultMemberLimitModal onClose={() => setDefaultLimitOpen(false)} />
      )}
    </>
  )
}
