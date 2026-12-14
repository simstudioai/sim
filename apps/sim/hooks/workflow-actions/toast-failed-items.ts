import { toast } from '@/lib/toast/sink'
import type { FailedItem } from '@/lib/workflows/operations/import-export'

/** Names every item a bulk action could not finish in one toast; shows nothing when none failed. */
export function toastFailedItems(
  action: 'duplicate' | 'export',
  failed: readonly FailedItem[],
  total: number
): void {
  if (failed.length === 0) return
  if (total === 1) {
    toast.error(`Failed to ${action} "${failed[0].name}"`, { description: failed[0].reason })
    return
  }
  toast.error(`Failed to ${action} ${failed.length} of ${total} items`, {
    description: failed.map(({ name, reason }) => `${name}: ${reason}`).join('; '),
  })
}
