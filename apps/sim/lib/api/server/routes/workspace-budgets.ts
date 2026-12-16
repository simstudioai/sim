import type { WorkspaceBudget } from '@/lib/billing/application/workspace-budgets/use-cases'

/** A workspace credit budget on the wire, its budget month as ISO timestamps. */
export function presentWorkspaceBudget(budget: WorkspaceBudget) {
  return {
    creditLimit: budget.creditLimit,
    creditsUsed: budget.creditsUsed,
    exhausted: budget.exhausted,
    period: { start: budget.period.start.toISOString(), end: budget.period.end.toISOString() },
    pendingRequestId: budget.pendingRequestId,
  }
}
