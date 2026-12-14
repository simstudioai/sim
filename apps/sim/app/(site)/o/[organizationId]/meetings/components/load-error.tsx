import { Chip } from '@sim/emcn-legacy'

interface LoadErrorProps {
  message: string
  onRetry: () => void
}

/** What a meetings view shows when its read failed. */
export function LoadError({ message, onRetry }: LoadErrorProps) {
  return (
    <div role='alert' className='flex flex-col items-center gap-3 p-6'>
      <p className='text-[var(--text-error)] text-small'>{message}</p>
      <Chip onClick={onRetry}>Retry</Chip>
    </div>
  )
}
