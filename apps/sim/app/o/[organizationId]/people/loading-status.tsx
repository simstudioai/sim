import { Loader } from '@sim/emcn'

interface LoadingStatusProps {
  children: string
}

export function LoadingStatus({ children }: LoadingStatusProps) {
  return (
    <div
      role='status'
      className='m-auto flex items-center gap-2 text-small text-[var(--text-muted)]'
    >
      <Loader animate />
      {children}
    </div>
  )
}
