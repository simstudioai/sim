import { LoadingStatus } from '@/components/ui/loading-status'
import { DesktopTitleBarLane } from '@/app/_shell/desktop-title-bar'

export function ChatLoadingState() {
  return (
    <div className='light desktop-title-bar-page fixed inset-0 z-[var(--z-dropdown)] flex flex-col bg-[var(--bg)]'>
      <DesktopTitleBarLane />
      <LoadingStatus>Loading chat…</LoadingStatus>
    </div>
  )
}
