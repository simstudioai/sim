import { Badge, cn } from '@sim/emcn'
import { formatDate } from '@sim/utils/formatting'
import type { WorkspaceBudgetData } from '@/lib/api/contracts/workspace-budgets'
import { formatCreditsLabel } from '@/lib/billing/credits/conversion'

interface WorkspaceBudgetMeterProps {
  budget: WorkspaceBudgetData & { creditLimit: number }
}

/** Credits used against a workspace's monthly budget, as a figure and a meter. */
export function WorkspaceBudgetMeter({ budget }: WorkspaceBudgetMeterProps) {
  const { creditsUsed, creditLimit } = budget
  const reached = creditsUsed >= creditLimit
  const share = creditLimit > 0 ? Math.min(1, creditsUsed / creditLimit) : 1

  return (
    <div className='flex flex-col gap-1.5'>
      <div className='flex flex-wrap items-baseline gap-x-2 gap-y-1'>
        <span className='whitespace-nowrap text-[var(--text-body)] text-sm tabular-nums'>
          {`${creditsUsed.toLocaleString()} of ${formatCreditsLabel(creditLimit)}`}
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
          {`Resets ${formatDate(new Date(budget.period.end))}`}
        </span>
      </div>
    </div>
  )
}
