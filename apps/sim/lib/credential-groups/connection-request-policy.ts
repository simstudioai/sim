import { z } from 'zod'
import { ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT } from '@/lib/credential-groups/limits'

export const CONNECTION_REQUEST_DAILY_LIMIT_MAX = 1000
export const CONNECTION_REQUEST_DAILY_LIMIT_DEFAULT = 50
const CONNECTION_REQUEST_EMAIL_DOMAIN_LIMIT = 50
export const CONNECTION_REQUEST_PROVIDER_LIMIT = 100

/**
 * Consumer mailbox providers. Allowing one lets a workflow ask anyone with an address there,
 * so the admin settings warn when one is entered.
 */
export const FREE_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  '163.com',
  'aol.com',
  'gmail.com',
  'gmx.com',
  'gmx.de',
  'googlemail.com',
  'hotmail.com',
  'icloud.com',
  'live.com',
  'mail.com',
  'me.com',
  'msn.com',
  'outlook.com',
  'proton.me',
  'protonmail.com',
  'qq.com',
  'yahoo.com',
  'yandex.com',
  'yandex.ru',
  'zoho.com',
])

const EMAIL_DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/

/** Lowercases, trims, de-duplicates, and sorts admin input, so stored lists compare stably. */
export function normalizeConnectionRequestList(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean))].sort()
}

const connectionRequestWorkspacesSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('all') }).strict(),
  z
    .object({
      mode: z.literal('selected'),
      workspaceIds: z
        .array(z.string().min(1).max(128))
        .max(ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT, 'Too many workspaces selected')
        .transform((ids) => [...new Set(ids)].sort()),
    })
    .strict(),
])

/**
 * What an organization admin allows workflows to ask for, as stored. "All" workspaces means
 * every workspace already allowed on the Access tab; a request never widens that allowlist.
 * Lists are normalized on parse. Lists may be empty here: a turned-off policy keeps whatever is
 * left, and a stored policy may name workspaces or integrations that have since gone away.
 */
export const storedConnectionRequestPolicySchema = z
  .object({
    enabled: z.boolean(),
    workspaces: connectionRequestWorkspacesSchema,
    emailDomains: z
      .array(z.string().max(253))
      .max(CONNECTION_REQUEST_EMAIL_DOMAIN_LIMIT, 'Too many email domains')
      .transform(normalizeConnectionRequestList)
      .pipe(z.array(z.string().regex(EMAIL_DOMAIN_PATTERN, 'Enter a domain such as example.com'))),
    providers: z
      .array(z.string().max(64))
      .max(CONNECTION_REQUEST_PROVIDER_LIMIT, 'Too many integrations selected')
      .transform(normalizeConnectionRequestList)
      .pipe(z.array(z.string().regex(PROVIDER_ID_PATTERN, 'Unknown integration'))),
    dailyLimit: z.number().int().min(1).max(CONNECTION_REQUEST_DAILY_LIMIT_MAX),
    sendEmail: z.boolean(),
  })
  .strict()

/**
 * A policy an admin saves. Turning requests on needs at least one domain, integration, and
 * workspace; a turned-off policy may hold empty lists, so an admin can always pause requests.
 */
export const connectionRequestPolicySchema = storedConnectionRequestPolicySchema.superRefine(
  (policy, context) => {
    if (!policy.enabled) return
    if (!policy.emailDomains.length)
      context.addIssue({ code: 'custom', message: 'Add at least one email domain' })
    if (!policy.providers.length)
      context.addIssue({ code: 'custom', message: 'Select at least one integration' })
    if (policy.workspaces.mode === 'selected' && !policy.workspaces.workspaceIds.length)
      context.addIssue({ code: 'custom', message: 'Select at least one workspace' })
  }
)

export type ConnectionRequestPolicy = z.output<typeof storedConnectionRequestPolicySchema>

/** The policy of an organization whose admin never saved one: requests are off. */
export const CONNECTION_REQUESTS_OFF: ConnectionRequestPolicy = {
  enabled: false,
  workspaces: { mode: 'all' },
  emailDomains: [],
  providers: [],
  dailyLimit: CONNECTION_REQUEST_DAILY_LIMIT_DEFAULT,
  sendEmail: false,
}

/**
 * Why the admin's policy refuses a workflow's connection request, or null when it allows it. The
 * reasons describe the workflow author's configuration, never the person asked.
 */
export function connectionRequestRefusal(
  policy: ConnectionRequestPolicy,
  request: {
    workspaceId: string
    email: string
    providerId: string
    /** The integration's name, as the refusal shows it. */
    integration: string
  }
): string | null {
  if (!policy.enabled) return 'Workflow connection requests are turned off for this organization'
  if (
    policy.workspaces.mode === 'selected' &&
    !policy.workspaces.workspaceIds.includes(request.workspaceId)
  )
    return 'This workspace is not allowed to request connections in Workflow connection requests'
  const domain = request.email.slice(request.email.lastIndexOf('@') + 1)
  if (!policy.emailDomains.includes(domain))
    return `Connection requests are not allowed for ${domain} addresses`
  if (!policy.providers.includes(request.providerId))
    return `Connection requests are not allowed for the ${request.integration} integration`
  return null
}
