import { cn } from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'
import type { SettingsAction } from '@/components/settings/settings-header'
import { countLabel } from '@/lib/core/utils/count-label'

interface RefreshIconProps {
  className?: string
}

function SpinningRefreshIcon(props: RefreshIconProps) {
  return <RefreshCw {...props} animate />
}

function NewLogsIndicator({ className }: RefreshIconProps) {
  return (
    <span className={cn(className, 'inline-flex items-center justify-center')} aria-hidden='true'>
      <span className='size-1.5 rounded-full bg-[var(--brand-blue)]' />
    </span>
  )
}

interface LogsRefreshActionOptions {
  newLogCount: number
  hasUpdates?: boolean
  isRefreshing: boolean
  onRefresh: () => void
}

/**
 * The Logs options-row chip, shown only while there is something to pull in (new or updated
 * runs) or a refresh is running. At rest, refresh stays in ⌘K.
 */
export function getLogsRefreshAction({
  newLogCount,
  hasUpdates = false,
  isRefreshing,
  onRefresh,
}: LogsRefreshActionOptions): SettingsAction | null {
  const hasNewLogs = newLogCount > 0
  if (!hasNewLogs && !hasUpdates && !isRefreshing) return null
  return {
    id: 'refresh',
    label: hasNewLogs
      ? countLabel(newLogCount, 'new log')
      : hasUpdates
        ? 'Updates available'
        : 'Refresh',
    icon: isRefreshing ? SpinningRefreshIcon : NewLogsIndicator,
    onSelect: onRefresh,
    disabled: isRefreshing,
    disabledReason: 'Refreshing logs',
  }
}
