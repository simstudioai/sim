'use client'

import { ChipDropdown } from '@sim/emcn'
import { noop } from '@sim/utils/helpers'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import {
  LOG_COLUMNS,
  LOGS_SEARCH_PLACEHOLDER,
} from '@/app/workspace/[workspaceId]/logs/log-columns'

const NO_VALUES: string[] = []

/** The Time, Workflow and Status dropdowns at rest, so the bar doesn't reflow when Logs loads. */
const scopeControls = (
  <>
    <ChipDropdown
      variant='ghost'
      aria-label='Time range'
      options={[]}
      value='All time'
      displayLabel='All time'
      onChange={noop}
      matchTriggerWidth={false}
    />
    <ChipDropdown
      variant='ghost'
      multiple
      aria-label='Workflow'
      allLabel='All workflows'
      options={[]}
      value={NO_VALUES}
      onChange={noop}
      matchTriggerWidth={false}
    />
    <ChipDropdown
      variant='ghost'
      multiple
      aria-label='Status'
      allLabel='All statuses'
      options={[]}
      value={NO_VALUES}
      onChange={noop}
      matchTriggerWidth={false}
    />
  </>
)

export default function LogsLoading() {
  return (
    <ResourceChromeFallback
      title='Logs'
      columns={LOG_COLUMNS}
      searchPlaceholder={LOGS_SEARCH_PLACEHOLDER}
      aside={scopeControls}
      hasSort
      hasFilter
    />
  )
}
