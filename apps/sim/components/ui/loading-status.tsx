import { cn, Spinner } from '@sim/emcn'

interface LoadingStatusProps {
  children: string
  /**
   * In the flow of a line, row or cell instead of centred in its view: an `inline-flex` span with
   * no margin of its own.
   */
  inline?: boolean
  /** Layout of an inline status: `flex` to take its own line, a row's padding or height. */
  className?: string
}

/**
 * A spinner announced as a status: the one loading line. Centred, it says a view is loading;
 * `inline`, a part of one. The label is for screen readers only.
 */
export function LoadingStatus({ children, inline = false, className }: LoadingStatusProps) {
  if (inline) {
    return (
      <span role='status' className={cn('inline-flex items-center', className)}>
        <Spinner />
        <span className='sr-only'>{children}</span>
      </span>
    )
  }
  return (
    <div role='status' className='m-auto flex w-fit items-center text-[var(--text-muted)]'>
      <Spinner />
      <span className='sr-only'>{children}</span>
    </div>
  )
}
