import { object, string } from '@/lib/sim-search/live/http'
import type { LiveAccount, NativeClient } from '@/lib/sim-search/live/types'

/** How a provider names the connected account's own user, as its contributors name people. */
const OWN_USER: Partial<Record<LiveAccount['provider'], { path: string; field: string }>> = {
  github: { path: '/user', field: 'login' },
  gitlab: { path: '/api/v4/user', field: 'username' },
  slack: { path: '/api/auth.test', field: 'user_id' },
}

/**
 * The provider user the member's own connection signs in as, which their OAuth token vouches
 * for, or undefined where the provider has no such lookup or it fails.
 */
export async function connectedUserId(
  provider: LiveAccount['provider'],
  client: NativeClient,
  signal: AbortSignal
): Promise<string | undefined> {
  const own = OWN_USER[provider]
  if (!own) return undefined
  try {
    return (
      string(object(await client.json(own.path, { memo: true, signal }))[own.field]) || undefined
    )
  } catch {
    // The lookup only links the member's own work to them; its failure leaves the search's
    // results as they are, unlinked, unless the search itself was cancelled.
    signal.throwIfAborted()
    return undefined
  }
}
