import { LoadingStatus } from '@/components/ui'
import { DesktopTitleBarLane } from '@/app/_shell/desktop-title-bar'

export default function AccessRequestsLoading() {
  return (
    <main className='desktop-title-bar-page flex flex-col bg-[var(--bg)]'>
      <DesktopTitleBarLane />
      <div className='flex flex-1 p-6'>
        <LoadingStatus>Loading requests…</LoadingStatus>
      </div>
    </main>
  )
}
