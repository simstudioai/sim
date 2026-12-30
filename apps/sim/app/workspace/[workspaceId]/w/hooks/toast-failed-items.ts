import { toast } from '@sim/emcn'
import type { FailedItem } from '@/lib/workflows/operations/import-export'

/**
 * Names every item a bulk action could not finish in one toast: an error when none finished, a
 * warning when some did. Shows nothing when none failed.
 */
export function toastFailedItems(
  action: 'duplicate' | 'export' | 'import',
  failed: readonly FailedItem[],
  total: number
): void {
  if (failed.length === 0) return
  if (total === 1) {
    toast.error(`Couldn't ${action} "${failed[0].name}"`, { description: failed[0].reason })
    return
  }
  const description = failed.map(({ name, reason }) => `${name}: ${reason}`).join('; ')
  if (failed.length === total) {
    toast.error(`Couldn't ${action} ${total} items`, { description })
    return
  }
  toast.warning(`Couldn't ${action} ${failed.length} of ${total} items`, { description })
}
