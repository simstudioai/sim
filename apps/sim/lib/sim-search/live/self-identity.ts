import { object, string } from '@/lib/sim-search/live/http'
import type { LiveAccount, NativeClient } from '@/lib/sim-search/live/types'

/**
 * How a provider names the connected account's own user, as its contributors name people.
 * `besideSearch` marks a lookup that may run alongside the search: it has its own rate limit and
 * the provider's searches spend well under the request budget, so it takes no request a search
 * needs. Elsewhere it runs after the search, which keeps first claim on the shared budget.
 */
const OWN_USER: Partial<
  Record<LiveAccount['provider'], { path: string; field: string; besideSearch?: true }>
> = {
  github: { path: '/user', field: 'login' },
  gitlab: { path: '/api/v4/user', field: 'username' },
  slack: { path: '/api/auth.test', field: 'user_id', besideSearch: true },
}

/** Whether the provider's own-user lookup may start alongside the member's search. */
export function connectedUserIdBesideSearch(provider: LiveAccount['provider']): boolean {
  return OWN_USER[provider]?.besideSearch === true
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
