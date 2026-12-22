import { Spinner } from '@sim/emcn'

interface LoadingStatusProps {
  children: string
}

/** A centered spinner with its label, announced as a status: the one "loading this view" line. */
export function LoadingStatus({ children }: LoadingStatusProps) {
  return (
    <div
      role='status'
      className='m-auto flex items-center gap-2 text-caption text-[var(--text-muted)]'
    >
      <Spinner />
      {children}
    </div>
  )
}
