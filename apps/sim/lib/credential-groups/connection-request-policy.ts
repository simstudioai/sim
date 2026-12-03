import { z } from 'zod'
import { ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT } from '@/lib/credential-groups/limits'

export const CONNECTION_REQUEST_DAILY_LIMIT_MAX = 1000
export const CONNECTION_REQUEST_DAILY_LIMIT_DEFAULT = 50
export const CONNECTION_REQUEST_EMAIL_DOMAIN_LIMIT = 50
export const CONNECTION_REQUEST_PROVIDER_LIMIT = 100

const EMAIL_DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/

function sortedUnique(values: readonly string[]): boolean {
  return values.every((value, index) => index === 0 || values[index - 1] < value)
}

/** A bare, lowercase domain such as `example.com`; wildcards and addresses are refused. */
const connectionRequestEmailDomainSchema = z
  .string()
  .regex(EMAIL_DOMAIN_PATTERN, 'Enter a domain such as example.com')

export const connectionRequestSettingsSchema = z
  .object({
    enabled: z.boolean(),
    emailDomains: z
      .array(connectionRequestEmailDomainSchema)
      .min(1, 'Add at least one email domain')
      .max(CONNECTION_REQUEST_EMAIL_DOMAIN_LIMIT)
      .refine(sortedUnique, 'Email domains must be sorted and unique'),
    providers: z
      .array(z.string().regex(PROVIDER_ID_PATTERN))
      .min(1, 'Select at least one integration')
      .max(CONNECTION_REQUEST_PROVIDER_LIMIT)
      .refine(sortedUnique, 'Integrations must be sorted and unique'),
    dailyLimit: z.number().int().min(1).max(CONNECTION_REQUEST_DAILY_LIMIT_MAX),
    sendEmail: z.boolean(),
  })
  .strict()

const connectionRequestWorkspacesSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('all') }).strict(),
  z
    .object({
      mode: z.literal('selected'),
      workspaceIds: z
        .array(z.string().min(1).max(128))
        .min(1, 'Select at least one workspace')
        .max(ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT)
        .refine(sortedUnique, 'Workspaces must be sorted and unique'),
    })
    .strict(),
])

/**
 * What an organization admin allows workflows to ask for. "All" workspaces means every
 * workspace already allowed on the Access tab; a request never widens that allowlist.
 */
export const connectionRequestPolicySchema = connectionRequestSettingsSchema
  .extend({ workspaces: connectionRequestWorkspacesSchema })
  .strict()

export type ConnectionRequestPolicy = z.output<typeof connectionRequestPolicySchema>

/** Lowercases, trims, sorts, and de-duplicates admin input before it is validated. */
export function normalizeConnectionRequestList(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean))].sort()
}
