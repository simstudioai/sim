import { Spinner } from '@sim/emcn'

/** Kept apart from the dashboard renderer so the route's loading fallback stays light. */
export function DashboardLoading() {
  return (
    <div role='status' className='flex flex-1 items-center justify-center'>
      <Spinner />
      <span className='sr-only'>Loading dashboard</span>
    </div>
  )
}
