import { generateId } from '@sim/utils/id'
import type { DbOrTx } from '@/lib/db/types'
import type { SourceAccountRow } from '@/lib/mothership/sources/accounts'
import { enqueueSourceDelivery } from '@/lib/mothership/sources/delivery'
import { observeItems, type SourceWitness } from '@/lib/mothership/sources/items'
import type { SourceProvider } from '@/lib/mothership/sources/types'

/**
 * Something an account saw outside a listing counts for the listing in progress, if there is one,
 * or else for the one whose removals wait on the next, so that it does not pass for missed there.
 */
export const witnessOf = (account: SourceAccountRow): SourceWitness => ({
  id: account.id,
  runId: account.syncState?.runId ?? account.heldRunId ?? generateId(),
})

/**
 * Records that an account can see a place, as reading what is in it shows. The place has to be one
 * that a listing found, which the caller looks up, so a read never brings in a place no listing has.
 */
export async function seePlace(
  tx: DbOrTx,
  provider: SourceProvider,
  account: SourceAccountRow,
  placeId: string
): Promise<void> {
  const witness = witnessOf(account)
  if (await observeItems(tx, provider, witness, [placeId]))
    await enqueueSourceDelivery(tx, {
      kind: 'places',
      accountId: account.id,
      runId: witness.runId,
      itemId: placeId,
    })
}
