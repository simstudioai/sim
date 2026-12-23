'use client'

import { ChipDropdown, ChipTabs, Library } from '@sim/emcn'
import { noop } from '@sim/utils/helpers'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import { LOG_COLUMNS, LOGS_VIEWS } from '@/app/workspace/[workspaceId]/logs/constants'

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
      icon={Library}
      title='Logs'
      columns={LOG_COLUMNS}
      tabs={<ChipTabs aria-label='Logs view' value='logs' options={LOGS_VIEWS} onChange={noop} />}
      searchPlaceholder='Search logs…'
      searchFixedWidth
      aside={scopeControls}
      hasSort
      hasFilter
    />
  )
}
