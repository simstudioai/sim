import { Spinner } from '@sim/emcn'

interface LoadingStatusProps {
  children: string
}

/** A centered spinner announced as a status: the one "loading this view" line. The label is for screen readers only. */
export function LoadingStatus({ children }: LoadingStatusProps) {
  return (
    <div role='status' className='m-auto flex w-fit items-center text-[var(--text-muted)]'>
      <Spinner />
      <span className='sr-only'>{children}</span>
    </div>
  )
}
