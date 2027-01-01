import type { Principal } from '@sim/auth/principal'
import { isPageRead, namedCaller } from '@/lib/core/application/audited-caller'
import type { ApplicationOperation, OperationUseCase } from '@/lib/core/application/operation'
import { recordExemptionUse } from '@/lib/permission-groups/exemption-audit'
import { withExemptionListener } from '@/lib/permission-groups/exemption-use.server'

/**
 * Runs an attempt at `operation`, recording each permission group restriction the caller's admin
 * exemption lets it past. A page asking for what a group hides records nothing, as its refusal
 * would not. Made as part of another attempt, such as sending to a chat it first reads, a page's
 * read counts toward that attempt.
 */
export function withExemptionAudit<T>(
  { principal, operation }: { principal: Principal; operation: ApplicationOperation },
  run: () => T
): T {
  if (isPageRead(principal, operation)) return run()
  const attempt = { operation: operation.id, actor: namedCaller(principal).actor }
  return withExemptionListener(
    (use) => recordExemptionUse(use, { attempt }),
    run,
    JSON.stringify(attempt)
  )
}

/** `useCase`, with its `execute` run as {@link withExemptionAudit}'s attempt at its operation. */
export function auditedUseCase<O extends ApplicationOperation, I, R>(
  useCase: OperationUseCase<O, I, R>
): OperationUseCase<O, I, R> {
  return {
    ...useCase,
    execute: (args) =>
      withExemptionAudit({ principal: args.principal, operation: useCase.operation }, () =>
        useCase.execute(args)
      ),
  }
}
