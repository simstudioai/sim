import { Badge, cn } from '@sim/emcn'
import { formatDate } from '@sim/utils/formatting'

interface WorkspaceBudgetMeterProps {
  creditsUsed: number
  creditLimit: number
  /** Exclusive end of the budget month, as an ISO timestamp. */
  periodEnd: string
}

/** Credits used against a workspace's monthly budget, as a figure and a meter. */
export function WorkspaceBudgetMeter({
  creditsUsed,
  creditLimit,
  periodEnd,
}: WorkspaceBudgetMeterProps) {
  const reached = creditsUsed >= creditLimit
  const share = creditLimit > 0 ? Math.min(1, creditsUsed / creditLimit) : 1

  return (
    <div className='flex flex-col gap-1.5'>
      <div className='flex items-baseline gap-2 whitespace-nowrap'>
        <span className='text-[var(--text-body)] text-sm tabular-nums'>
          {`${creditsUsed.toLocaleString()} of ${creditLimit.toLocaleString()} credits`}
        </span>
        {reached && (
          <Badge variant='red' size='sm'>
            Budget reached
          </Badge>
        )}
      </div>
      <div className='flex items-center gap-2'>
        <div
          className='h-[4px] w-[120px] overflow-hidden rounded-full bg-[var(--border)]'
          role='meter'
          aria-label='Share of the monthly budget used'
          aria-valuemin={0}
          aria-valuemax={creditLimit}
          aria-valuenow={Math.min(creditsUsed, creditLimit)}
        >
          <div
            className={cn(
              'h-full rounded-full',
              reached ? 'bg-[var(--text-error)]' : 'bg-[var(--brand-blue)]'
            )}
            style={{ width: `${share * 100}%` }}
          />
        </div>
        <span className='text-[var(--text-muted)] text-caption'>
          {`Resets ${formatDate(new Date(periodEnd))}`}
        </span>
      </div>
    </div>
  )
}
