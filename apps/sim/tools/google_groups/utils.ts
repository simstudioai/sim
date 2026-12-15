/** The scope the Groups Settings API needs. */
export const GROUPS_SETTINGS_SCOPE = 'https://www.googleapis.com/auth/apps.groups.settings'

/**
 * Refuses a Groups Settings call made with a signed-in Google account, before Google answers it
 * with a 403 that reads as "reconnect". Sim never asks for `apps.groups.settings` when a Google
 * Groups account connects, so such a token never holds it and reconnecting cannot grant it; only
 * a service account with domain-wide delegation can. The tools leave `credentialKind` unset on
 * purpose: token resolution would refuse first with a generic "credential type not supported"
 * error, so this check is what tells the user which credential to pick. Remove this once the
 * scope joins the `google-groups` consent scopes in `lib/oauth/oauth.ts`.
 */
export function assertGroupsSettingsCredential(credentialType: unknown, action: string): void {
  if (credentialType !== 'oauth' && credentialType !== 'managed_oauth') return
  throw new Error(
    `${action} needs a Google service account with domain-wide delegation and the ${GROUPS_SETTINGS_SCOPE} scope authorized. A signed-in Google account cannot be granted this scope, so reconnecting it will not help. Select a service account credential instead.`
  )
}
