import type { Principal } from '@sim/auth/principal'
import { isPageRead, namedCaller } from '@/lib/core/application/audited-caller'
import type { ApplicationOperation } from '@/lib/core/application/operation'
import { recordExemptionUse } from '@/lib/permission-groups/exemption-audit'
import { withExemptionListener } from '@/lib/permission-groups/exemption-use.server'

/**
 * Runs an attempt at `operation`, recording each permission group restriction the caller's admin
 * exemption lets it past. A page asking for what a group hides records nothing, as its refusal
 * would not.
 */
export function withExemptionAudit<T>(
  { principal, operation }: { principal: Principal; operation: ApplicationOperation },
  run: () => T
): T {
  const attempt = { operation: operation.id, actor: namedCaller(principal).actor }
  return withExemptionListener(
    (use) => {
      if (!isPageRead(principal, operation)) recordExemptionUse(use, { attempt })
    },
    run,
    JSON.stringify(attempt)
  )
}
