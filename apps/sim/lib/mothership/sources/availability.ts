import { env } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import { isFeatureEnabled, isFeatureKnownEnabled } from '@/lib/core/config/feature-flags'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

/** Whether this deployment has an assistant service to keep sources for at all. */
export const canHaveSources = (): boolean => isHosted && Boolean(env.COPILOT_API_KEY)

/** Whether the assistant's crawler may be bound to an organization's connected accounts. */
export async function isSourcesEnabled(organizationId: string): Promise<boolean> {
  return (
    canHaveSources() &&
    (await isFeatureEnabled('assistant-document-memory', { orgId: organizationId }))
  )
}

/**
 * {@link isSourcesEnabled} where the answer decides to take in every member's accounts: false when
 * the flags could not be read, rather than the fallback's guess.
 */
export async function isSourcesKnownEnabled(organizationId: string): Promise<boolean> {
  return (
    canHaveSources() &&
    (await isFeatureKnownEnabled('assistant-document-memory', { orgId: organizationId })) === true
  )
}

/**
 * Whether an organization lets the crawler use its members' own connections at all: one that
 * blocks personal connections does so for everyone, so none of its accounts may be used.
 */
export async function mayCrawlPersonalAccounts(organizationId: string): Promise<boolean> {
  const config = await getUserPermissionConfigForOrganization(organizationId, null)
  return !capabilityDeniedBy('credentials.personal', config)
}
