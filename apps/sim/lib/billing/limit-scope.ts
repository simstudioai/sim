/**
 * Whether a usage refusal's scope is a limit only an admin can raise (a per-member cap or a
 * workspace credit budget), so a blocked surface offers no Upgrade the person cannot act on.
 * Client-safe: takes the scope as the API returned it.
 */
export function isAdminRaisedScope(scope: unknown): boolean {
  return scope === 'member' || scope === 'workspace'
}
