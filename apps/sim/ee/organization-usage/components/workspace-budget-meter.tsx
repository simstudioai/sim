import { Badge } from '@sim/emcn'
import { formatCount, formatDate } from '@sim/utils/formatting'
import type { WorkspaceBudgetData } from '@/lib/api/contracts/workspace-budgets'
import { formatCreditsLabel } from '@/lib/billing/credits/conversion'
import { SegmentedMeter } from '@/app/workspace/[workspaceId]/settings/components/segmented-meter'

/** A credit budget is far too large to draw one pill per credit, so it reads as tenths. */
const BUDGET_METER_SEGMENTS = 10

interface WorkspaceBudgetMeterProps {
  budget: WorkspaceBudgetData & { creditLimit: number }
}

/** Credits used against a workspace's monthly budget, as a figure and a meter. */
export function WorkspaceBudgetMeter({ budget }: WorkspaceBudgetMeterProps) {
  const { creditsUsed, creditLimit, exhausted: reached } = budget

  return (
    <div className='flex flex-col gap-1.5'>
      <div className='flex flex-wrap items-baseline gap-x-2 gap-y-1'>
        <span className='text-sm whitespace-nowrap text-[var(--text-primary)] tabular-nums'>
          {`${formatCount(creditsUsed)} of ${formatCreditsLabel(creditLimit)}`}
        </span>
        {reached && <Badge variant='red'>Budget reached</Badge>}
      </div>
      <div className='flex items-center gap-2'>
        <SegmentedMeter
          className='w-30'
          used={creditsUsed}
          total={creditLimit}
          segments={BUDGET_METER_SEGMENTS}
        />
        <span className='text-caption text-[var(--text-muted)]'>
          {`Resets ${formatDate(new Date(budget.period.end))}`}
        </span>
      </div>
    </div>
  )
}
