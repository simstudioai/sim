import { SimWordmark } from '@sim/emcn-legacy'
import { DesktopTitleBarLane } from '@/app/_shell/desktop-title-bar'

/** Shared full-screen loading surface for the standalone site routes. */
export function ApplicationLoading() {
  return (
    <div
      role='status'
      aria-label='Loading Sim'
      className='desktop-title-bar-page flex w-full items-center justify-center bg-[var(--bg)]'
    >
      <DesktopTitleBarLane />
      <SimWordmark size='loading' tone='brand-muted' />
    </div>
  )
}
