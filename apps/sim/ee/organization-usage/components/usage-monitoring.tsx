'use client'

import { useState } from 'react'
import { ChipTabs, toast } from '@sim/emcn'
import { ArrowUpRight, Credit, Download, List, SlidersHorizontal } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import {
  MAX_CUSTOM_RANGE_DAYS,
  type UsageBreakdownDimension,
} from '@/lib/api/contracts/organization-usage'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { saveBlob } from '@/lib/uploads/client/download'
import { DateRangeFilter } from '@/app/workspace/[workspaceId]/components/date-range-filter'
import {
  ManageCreditsModal,
  type ManageCreditsTarget,
} from '@/app/workspace/[workspaceId]/settings/components/manage-credits-modal'
import { serializeAuditLogFilters } from '@/ee/audit-logs/search-params'
import { ActivityPanel } from '@/ee/organization-usage/components/activity-panel'
import { OrganizationActivityOverview } from '@/ee/organization-usage/components/activity-summary'
import { AdoptionPanel } from '@/ee/organization-usage/components/adoption-panel'
import { DefaultMemberLimitModal } from '@/ee/organization-usage/components/default-member-limit-modal'
import { GleanImportAdoption } from '@/ee/organization-usage/components/glean-import-adoption'
import { SearchRequestsPanel } from '@/ee/organization-usage/components/search-requests-panel'
import { UsageCalendar } from '@/ee/organization-usage/components/usage-calendar'
import { UsageConsumers } from '@/ee/organization-usage/components/usage-consumers'
import { UsageCredits } from '@/ee/organization-usage/components/usage-credits'
import { UsageTopCards } from '@/ee/organization-usage/components/usage-top-cards'
import { WorkspaceBudgetSection } from '@/ee/organization-usage/components/workspace-budget-section'
import {
  COLLAPSED_ROW_COUNT,
  EXPANDED_ROW_COUNT,
  PERIOD_OPTIONS,
  USAGE_OVERVIEW_TAB,
  USAGE_SECTION_LABELS,
  USAGE_TAB_LABELS,
  USAGE_TAB_ORDER,
} from '@/ee/organization-usage/constants'
import { useUsageWindow } from '@/ee/organization-usage/hooks/use-usage-window'
import {
  serializeOrganizationUsageParams,
  usageWorkspaceParam,
} from '@/ee/organization-usage/search-params'
import {
  useOrganizationUsageBreakdown,
  useOrganizationUsageOverview,
} from '@/hooks/queries/organization-usage'

const TABS = USAGE_TAB_ORDER.map((tab) => ({ value: tab, label: USAGE_TAB_LABELS[tab] }))

const DAY_MS = 24 * 60 * 60 * 1000

function unitLabel(unit: 'credits' | 'tokens') {
  return <span className='text-caption text-[var(--text-muted)]'>{unit}</span>
}

interface UsageMonitoringProps {
  organizationId: string
  /**
   * Base path of the events drill-down, built by the settings switch the same way it
   * builds `creditUsageHref` and `billingHref`. The panel appends its own window.
   */
  eventsHref: string
  /** Base path of the audit-logs section, which the workspace drill-down scopes. */
  auditLogsHref: string
}

export function UsageMonitoring({
  organizationId,
  eventsHref: eventsBaseHref,
  auditLogsHref: auditLogsBaseHref,
}: UsageMonitoringProps) {
  const router = useRouter()
  const { hosted, features } = useDeploymentShape()
  const { window, tab, workspace, expanded, preset, startDate, endDate, setState } =
    useUsageWindow()
  const workspaceView = useSettingsSubview({ idParam: usageWorkspaceParam.key })
  const [isExporting, setIsExporting] = useState(false)
  const [creditsTarget, setCreditsTarget] = useState<ManageCreditsTarget | null>(null)
  const [defaultLimitOpen, setDefaultLimitOpen] = useState(false)

  const isOverview = tab === USAGE_OVERVIEW_TAB
  /** Resolve bookmarked workspace IDs before opening the credit drill-down. */
  const isWorkspaceSelected = tab === 'workspace' && Boolean(workspace)

  /** Member credit caps are enforced only on hosted deployments. */
  const canManageCredits = tab === 'member' && hosted

  const overview = useOrganizationUsageOverview(organizationId, window, { enabled: isOverview })
  /** Use the full workspace page to resolve IDs selected from an expanded list. */
  const workspaceList = useOrganizationUsageBreakdown(organizationId, window, 'workspace', {
    enabled: isWorkspaceSelected,
    limit: EXPANDED_ROW_COUNT,
  })
  const workspaceName = workspaceList.data?.rows.find((row) => row.id === workspace)?.label
  /**
   * Resolved, not merely present — and only once the list has actually loaded, so a
   * deep link does not flash the Workspaces tab before its own detail view.
   */
  const isWorkspaceDetail =
    isWorkspaceSelected && (workspaceList.isLoading || workspaceName !== undefined)

  /** These tabs draw no ranked list of their own; the value is never fetched. */
  const drawsOwnPanel = isOverview || tab === 'activity' || tab === 'adoption' || tab === 'search'
  const dimension: UsageBreakdownDimension = isWorkspaceDetail
    ? 'workflow'
    : drawsOwnPanel
      ? 'member'
      : (tab as UsageBreakdownDimension)

  /**
   * Per breakdown, not per page: the drill-down shows two lists at once, so opening
   * one tail has to leave its neighbour at the count it was rendered with.
   */
  const rowLimitFor = (target: UsageBreakdownDimension) =>
    expanded.includes(target) ? EXPANDED_ROW_COUNT : COLLAPSED_ROW_COUNT

  /** Offer expansion only while the API can return additional rows. */
  const expandOtherFor = (target: UsageBreakdownDimension) =>
    rowLimitFor(target) < EXPANDED_ROW_COUNT
      ? () => void setState({ expanded: [...expanded, target] })
      : undefined

  const breakdown = useOrganizationUsageBreakdown(organizationId, window, dimension, {
    enabled: !drawsOwnPanel,
    limit: rowLimitFor(dimension),
    ...(isWorkspaceDetail && workspace ? { workspaceId: workspace } : {}),
  })
  const workspaceOverview = useOrganizationUsageOverview(organizationId, window, {
    enabled: isWorkspaceDetail,
    ...(workspace ? { workspaceId: workspace } : {}),
  })

  /** Audit logs have a separate deployment flag and incompatible period presets. */
  const auditLogsHref =
    hosted || features.auditLogs ? serializeAuditLogFilters(auditLogsBaseHref, { workspace }) : null

  const eventsHref = serializeOrganizationUsageParams(eventsBaseHref, {
    preset: window.preset,
    startDate: window.startDate ?? null,
    endDate: window.endDate ?? null,
  })

  const handlePeriodChange = (value: string) => {
    void setState({
      preset: value as typeof preset,
      startDate: null,
      endDate: null,
    })
  }

  const handleDateRangeApply = (nextStart: string, nextEnd: string) => {
    const spanDays = Math.ceil(
      (new Date(nextEnd).getTime() - new Date(nextStart).getTime()) / DAY_MS
    )
    if (spanDays + 1 > MAX_CUSTOM_RANGE_DAYS) {
      toast.error("Couldn't apply range", {
        description: `Select ${MAX_CUSTOM_RANGE_DAYS} days or fewer`,
      })
      return
    }
    void setState({
      preset: 'custom',
      startDate: nextStart,
      endDate: nextEnd,
    })
  }

  const handleExport = async () => {
    if (isExporting) return
    setIsExporting(true)
    const params = new URLSearchParams({
      preset: window.preset,
      timezone: window.timezone,
    })
    if (window.startDate) params.set('startDate', window.startDate)
    if (window.endDate) params.set('endDate', window.endDate)

    try {
      const isAdoption = tab === 'adoption'
      // boundary-raw-fetch: downloads a CSV blob and reads X-Export-Truncated before saving — a plain anchor navigation can do neither
      const response = await fetch(
        `/api/organizations/${organizationId}/usage/${isAdoption ? 'adoption/' : ''}export?${params.toString()}`
      )
      if (!response.ok) {
        toast.error("Couldn't export usage")
        return
      }
      if (response.headers.get('X-Export-Truncated') === '1') {
        toast.warning('Export cut short', {
          description: isAdoption
            ? 'Includes only the most active members'
            : 'Narrow the date range to export everything',
        })
      }

      saveBlob(
        await response.blob(),
        `organization-${isAdoption ? 'adoption' : 'usage'}-${new Date().toISOString().slice(0, 10)}.csv`
      )
    } catch {
      toast.error("Couldn't export usage")
    } finally {
      setIsExporting(false)
    }
  }

  /** A workspace opened from the Activity breakdown is its own detail page, like a Workspaces row. */
  if (tab === 'activity' && workspace) {
    return <ActivityPanel organizationId={organizationId} />
  }

  if (isWorkspaceDetail && workspace) {
    return (
      <SettingsPanel
        back={{ onSelect: () => workspaceView.close() }}
        title={workspaceName ?? 'Workspace usage'}
        actions={
          auditLogsHref
            ? [
                {
                  /** Organization admins may lack workspace membership, so link to organization audit logs. */
                  label: 'Open logs',
                  icon: ArrowUpRight,
                  onSelect: () => router.push(auditLogsHref),
                  onPrefetch: () => router.prefetch(auditLogsHref),
                },
              ]
            : []
        }
      >
        {hosted && (
          <WorkspaceBudgetSection organizationId={organizationId} workspaceId={workspace} />
        )}
        {/** The server withholds the organization allowance from a single workspace. */}
        {!workspaceOverview.isLoading && (
          <SettingsSection label='Credits'>
            <UsageCredits
              overview={workspaceOverview.data}
              error={workspaceOverview.error}
              isRetrying={workspaceOverview.isFetching}
              isPlaceholderData={workspaceOverview.isPlaceholderData}
              onRetry={() => void workspaceOverview.refetch()}
            />
          </SettingsSection>
        )}
        <UsageCalendar
          organizationId={organizationId}
          timezone={window.timezone}
          workspaceId={workspace}
        />
        <UsageConsumers
          dimension='workflow'
          title={USAGE_SECTION_LABELS.workflow}
          actions={unitLabel('credits')}
          breakdown={breakdown.data}
          error={breakdown.error}
          isRetrying={breakdown.isFetching}
          onRetry={() => void breakdown.refetch()}
          isPlaceholderData={breakdown.isPlaceholderData}
          onExpandOther={expandOtherFor('workflow')}
        />
        <OrganizationActivityOverview
          organizationId={organizationId}
          window={window}
          workspaceId={workspace}
        />
      </SettingsPanel>
    )
  }

  return (
    <>
      <SettingsPanel
        actions={[
          ...(hosted
            ? [
                {
                  label: 'Default member limit',
                  icon: SlidersHorizontal,
                  onSelect: () => setDefaultLimitOpen(true),
                },
              ]
            : []),
          {
            label: 'Usage events',
            icon: List,
            onSelect: () => router.push(eventsHref),
            onPrefetch: () => router.prefetch(eventsHref),
          },
          {
            label: 'Export',
            icon: Download,
            onSelect: () => void handleExport(),
            disabled: isExporting,
            disabledReason: 'Exporting usage',
          },
        ]}
        tabs={
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <div className='max-w-full overflow-x-auto'>
              <ChipTabs
                aria-label='Insights views'
                options={TABS}
                value={tab}
                onChange={(value) =>
                  void setState({
                    tab: value,
                    workspace: null,
                    expanded: null,
                  })
                }
              />
            </div>
            {/** Calendar-day bounds stay date-only; the server makes the end exclusive. */}
            <DateRangeFilter
              options={PERIOD_OPTIONS}
              customValue='custom'
              value={preset}
              variant='ghost'
              edge='end'
              startDate={startDate ?? undefined}
              endDate={endDate ?? undefined}
              align='end'
              onPresetChange={handlePeriodChange}
              onRangeChange={handleDateRangeApply}
            />
          </div>
        }
      >
        {isOverview ? (
          <>
            {!overview.isLoading && (
              <SettingsSection label='Credits'>
                <UsageCredits
                  overview={overview.data}
                  error={overview.error}
                  isRetrying={overview.isFetching}
                  isPlaceholderData={overview.isPlaceholderData}
                  onRetry={() => void overview.refetch()}
                />
              </SettingsSection>
            )}
            <UsageCalendar organizationId={organizationId} timezone={window.timezone} />
            <UsageTopCards
              organizationId={organizationId}
              window={window}
              overview={overview.data}
              overviewError={overview.error}
              isOverviewFetching={overview.isFetching}
              onOverviewRetry={() => void overview.refetch()}
              isOverviewPlaceholderData={overview.isPlaceholderData}
              onViewAll={(target) =>
                void setState({
                  tab: target,
                  workspace: null,
                  expanded: null,
                })
              }
            />
            <OrganizationActivityOverview organizationId={organizationId} window={window} />
          </>
        ) : tab === 'activity' ? (
          <ActivityPanel organizationId={organizationId} />
        ) : tab === 'adoption' ? (
          <>
            <GleanImportAdoption organizationId={organizationId} />
            <AdoptionPanel organizationId={organizationId} />
          </>
        ) : tab === 'search' ? (
          <SearchRequestsPanel organizationId={organizationId} />
        ) : (
          <UsageConsumers
            dimension={dimension}
            title={USAGE_SECTION_LABELS[dimension]}
            actions={unitLabel(dimension === 'byok' ? 'tokens' : 'credits')}
            breakdown={breakdown.data}
            error={breakdown.error}
            isRetrying={breakdown.isFetching}
            onRetry={() => void breakdown.refetch()}
            isPlaceholderData={breakdown.isPlaceholderData}
            onExpandOther={expandOtherFor(dimension)}
            {...(tab === 'workspace'
              ? {
                  onSelectRow: (row) => workspaceView.open(row.id),
                }
              : {})}
            {...(canManageCredits
              ? {
                  rowActions: (row) => [
                    {
                      label: 'Manage credits',
                      icon: Credit,
                      onSelect: () => setCreditsTarget({ userId: row.id, name: row.label }),
                    },
                  ],
                }
              : {})}
          />
        )}
      </SettingsPanel>
      {/** Keep the modal outside the panel’s content-spacing layout. */}
      {canManageCredits && (
        <ManageCreditsModal
          key={creditsTarget?.userId ?? 'none'}
          open={creditsTarget !== null}
          onOpenChange={(open) => {
            if (!open) setCreditsTarget(null)
          }}
          organizationId={organizationId}
          member={creditsTarget}
        />
      )}
      {hosted && (
        <DefaultMemberLimitModal
          open={defaultLimitOpen}
          onOpenChange={setDefaultLimitOpen}
          organizationId={organizationId}
        />
      )}
    </>
  )
}
