'use client'

import { getBrowserTimezone, isCalendarDate } from '@sim/utils/timezone'
import { useQueryStates } from 'nuqs'
import { ADOPTION_MAX_PAGE } from '@/lib/api/contracts/organization-adoption'
import {
  MAX_CUSTOM_RANGE_DAYS,
  type UsageWindowPreset,
} from '@/lib/api/contracts/organization-usage'
import { ACTIVITY_MAX_PAGE } from '@/lib/billing/core/organization-activity'
import { formatDateShort } from '@/lib/core/utils/date-display'
import { DEFAULT_USAGE_PRESET, PERIOD_LABELS } from '@/ee/organization-usage/constants'
import {
  organizationUsageParsers,
  organizationUsageUrlKeys,
} from '@/ee/organization-usage/search-params'
import type { OrganizationUsageWindowKey } from '@/hooks/queries/utils/organization-usage-keys'

const DAY_MS = 24 * 60 * 60 * 1000

/** Match server date validation so invalid links fall back before issuing requests. */
export function isUsableCustomRange(start: string | null, end: string | null): boolean {
  if (!isCalendarDate(start) || !isCalendarDate(end)) return false
  const from = new Date(`${start}T00:00:00.000Z`).getTime()
  const to = new Date(`${end}T00:00:00.000Z`).getTime()
  if (to < from) return false
  return Math.round((to - from) / DAY_MS) + 1 <= MAX_CUSTOM_RANGE_DAYS
}

/** Resolve shared URL filters, falling back when a custom range is invalid. */
export function useUsageWindow() {
  const [state, setState] = useQueryStates(organizationUsageParsers, organizationUsageUrlKeys)
  const timezone = getBrowserTimezone()

  const isResolvedCustom =
    state.preset === 'custom' && isUsableCustomRange(state.startDate, state.endDate)
  const preset: UsageWindowPreset =
    state.preset === 'custom' && !isResolvedCustom ? DEFAULT_USAGE_PRESET : state.preset

  const window: OrganizationUsageWindowKey = {
    preset,
    ...(isResolvedCustom
      ? { startDate: state.startDate ?? undefined, endDate: state.endDate ?? undefined }
      : {}),
    timezone,
  }

  const periodLabel = isResolvedCustom
    ? `${formatDateShort(state.startDate as string)} - ${formatDateShort(state.endDate as string)}`
    : PERIOD_LABELS[preset]

  return {
    window,
    tab: state.tab,
    workspace: state.workspace,
    activityDimension: state.activityDimension,
    activitySort: state.activitySort,
    activityPage: Math.min(ACTIVITY_MAX_PAGE, Math.max(0, state.activityPage)),
    adoptionSort: state.adoptionSort,
    adoptionPage: Math.min(ADOPTION_MAX_PAGE, Math.max(0, state.adoptionPage)),
    adoptionDimension: state.adoptionDimension,
    searchGroup: state.searchGroup,
    gleanImportState: state.gleanImportState,
    expanded: state.expanded,
    preset,
    startDate: state.startDate,
    endDate: state.endDate,
    periodLabel,
    setState,
  }
}
