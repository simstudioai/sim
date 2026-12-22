import { resolveCredentialDisplay } from '@/lib/integrations/credential-display'

/** The brand icon of a sign-in or service account provider, where the catalog knows it. */
export function credentialIcon(providerId: string) {
  return resolveCredentialDisplay({ type: 'oauth', displayName: '', providerId }).icon ?? undefined
}
