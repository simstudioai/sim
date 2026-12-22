import { db } from '@sim/db'
import { ssoProvider } from '@sim/db/schema'
import { ssoProviderDomainKey } from '@sim/db/sso-primary-provider'
import { isEmailInSSODomain, normalizeSSODomain } from '@sim/utils/sso-domain'
import { and, eq, sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'

/**
 * Whether the organization has an identity provider that can sign someone in. Domain verification
 * is what sign-in resolution requires of a provider, so this asks exactly that and no more — a
 * stricter test here would stop enforcing a requirement that sign-in can still satisfy.
 */
export async function hasSignInCapableSsoProvider(
  organizationId: string,
  executor: DbOrTx = db
): Promise<boolean> {
  const [row] = await executor
    .select({ id: ssoProvider.id })
    .from(ssoProvider)
    .where(
      and(eq(ssoProvider.organizationId, organizationId), eq(ssoProvider.domainVerified, true))
    )
    .limit(1)
  return row !== undefined
}

/**
 * Whether an identity provider on a verified domain can sign in, and so verify, this address: SSO
 * sign-in marks an email verified only when it is on the provider's domain.
 */
export async function hasSignInCapableSsoProviderForEmail(email: string): Promise<boolean> {
  const domain = normalizeSSODomain(email.slice(email.lastIndexOf('@') + 1))
  if (!domain || !isEmailInSSODomain(email, domain)) return false
  const [row] = await db
    .select({ id: ssoProvider.id })
    .from(ssoProvider)
    .where(and(eq(ssoProvider.domainVerified, true), sql`${ssoProviderDomainKey} = ${domain}`))
    .limit(1)
  return row !== undefined
}
