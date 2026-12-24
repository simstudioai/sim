import { generateId } from '@sim/utils/id'
import type { SourceAccountRow } from '@/lib/mothership/sources/accounts'
import type { SourceWitness } from '@/lib/mothership/sources/items'

/**
 * Something an account saw outside a listing counts for the listing in progress, if there is one,
 * or else for the one whose removals wait on the next, so that it does not pass for missed there.
 */
export const witnessOf = (account: SourceAccountRow): SourceWitness => ({
  id: account.id,
  runId: account.syncState?.runId ?? account.heldRunId ?? generateId(),
})
