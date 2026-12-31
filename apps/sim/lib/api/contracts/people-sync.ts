import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'

const params = z.object({ id: organizationIdSchema })
const path = '/api/organizations/[id]/people/sync'

/** Credentials used to read the organization's directory on a schedule. */
export const peopleSyncConfigSchema = z.discriminatedUnion('source', [
  z
    .object({
      source: z.literal('okta'),
      domain: z.string().trim().min(1).max(255),
      token: z
        .string()
        .trim()
        .min(1)
        .max(32_768)
        .regex(/^[!-~]+$/, 'Enter a valid API token'),
    })
    .strict(),
  z
    .object({
      source: z.literal('entra'),
      tenantId: z.guid({ error: 'Enter a valid directory (tenant) ID.' }),
      clientId: z.guid({ error: 'Enter a valid application (client) ID.' }),
      clientSecret: z.string().trim().min(1).max(8192),
    })
    .strict(),
  z.object({ source: z.literal('scim') }).strict(),
])
export type PeopleSyncConfig = z.infer<typeof peopleSyncConfigSchema>

/** Directory fields a sync clears, instead of failing, when the source returns them too long or as the wrong type. */
const directoryIssueFieldSchema = z.enum(['title', 'department', 'location', 'manager'])
export type DirectoryIssueField = z.infer<typeof directoryIssueFieldSchema>

const status = z.object({
  source: z.enum(['okta', 'entra', 'scim']),
  state: z.enum(['scheduled', 'syncing', 'failed', 'queued', 'paused']),
  domain: z.string().optional(),
  tenantId: z.string().optional(),
  clientId: z.string().optional(),
  lastAttemptAt: z.iso.datetime().nullable(),
  lastSuccessAt: z.iso.datetime().nullable(),
  lastFailedAt: z.iso.datetime().nullable(),
  nextSyncAt: z.iso.datetime().nullable(),
  lastError: z.string().nullable(),
  progress: z
    .object({
      phase: z.enum(['users', 'relationships', 'publish']),
      usersRead: z.number().int().nonnegative(),
    })
    .nullable(),
  retryAt: z.iso.datetime().nullable(),
  retryBlocked: z.boolean(),
  /** People the chart shows from this directory. */
  peopleCount: z.number().int().nonnegative(),
  /**
   * People the chart shows from this directory with no manager who also lead no one, so leaders at
   * the top are left out. Someone whose manager couldn't be matched counts only if no one reports
   * to them; the references themselves count toward `unmatchedManagers`.
   */
  peopleWithoutManager: z.number().int().nonnegative(),
  /** Distinct manager references the last publish matched to nobody, such as departed managers. */
  unmatchedManagers: z.number().int().nonnegative(),
  /** What the last publish could not take as the source gave it. */
  issueCounts: z.object({
    /** Shared emails settled by the account whose login matches. */
    resolved: z.number().int().nonnegative(),
    /**
     * Accounts with no usable email, or sharing one no login settles, that the chart still shows
     * with their last published details.
     */
    kept: z.number().int().nonnegative(),
    /** Accounts with no usable email, or sharing one no login settles, left out of the chart. */
    skipped: z.number().int().nonnegative(),
    /** Accounts published without a field or a manager link. */
    changed: z.number().int().nonnegative(),
  }),
})
export type PeopleSyncStatus = z.infer<typeof status>

/** The sections of the sync warnings, in the order the dialog and the export list them. */
export const PEOPLE_SYNC_ISSUE_CATEGORIES = ['resolved', 'kept', 'skipped', 'changed'] as const
export type PeopleSyncIssueCategory = (typeof PEOPLE_SYNC_ISSUE_CATEGORIES)[number]

/** How many kept and skipped accounts the preview shows from each section. */
export const PEOPLE_SYNC_ISSUE_PREVIEW_SIZE = 3

/** One account the last publish skipped, kept or changed, and why. */
const syncIssue = z.object({
  kind: z.enum([
    'duplicate_email',
    'invalid_email',
    'field_cleared',
    'manager_cleared',
    'manager_ambiguous',
  ]),
  externalId: z.string(),
  /** The address as the source gave it; missing or malformed for `invalid_email`. */
  email: z.string().nullable(),
  login: z.string().nullable(),
  name: z.string(),
  title: z.string().nullable(),
  /** Fields a `field_cleared` account lost. */
  fields: z.array(directoryIssueFieldSchema),
  /** How a shared email was settled; null for every other kind. */
  resolution: z.enum(['auto', 'needs_review']).nullable(),
  /** The manager reference several accounts match, for `manager_ambiguous`; null for every other kind. */
  reference: z.string().nullable(),
  /** The chart still shows this account's last published details. */
  keptPrevious: z.boolean(),
  /** The first publish that recorded this issue for the account. */
  since: z.iso.datetime(),
  /** For a shared email settled automatically, the account the chart shows with it. */
  chosenName: z.string().nullable(),
})
export type PeopleSyncIssue = z.infer<typeof syncIssue>

/** What the dialog shows of a kept or skipped account. */
const syncIssuePreview = syncIssue.pick({
  kind: true,
  externalId: true,
  email: true,
  login: true,
  name: true,
  title: true,
  since: true,
})
export type PeopleSyncIssuePreview = z.infer<typeof syncIssuePreview>

export const getPeopleSyncContract = defineRouteContract({
  method: 'GET',
  path,
  params,
  response: { mode: 'json', schema: z.object({ sync: status.nullable() }) },
})
export const configurePeopleSyncContract = defineRouteContract({
  method: 'PUT',
  path,
  params,
  body: peopleSyncConfigSchema,
  response: { mode: 'json', schema: z.object({ sync: status }) },
})
export const runPeopleSyncContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/people/sync/run',
  params,
  response: { mode: 'json', schema: z.object({ sync: status }) },
})
/** The first few kept and skipped accounts; the status's `issueCounts` holds every category's total. */
export const previewPeopleSyncIssuesContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/people/sync/issues',
  params,
  response: {
    mode: 'json',
    schema: z.object({ kept: z.array(syncIssuePreview), skipped: z.array(syncIssuePreview) }),
  },
})
/** Every issue as CSV, for working through at the source. */
export const exportPeopleSyncIssuesContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/people/sync/issues/export',
  params,
  response: { mode: 'binary' },
})
export const disconnectPeopleSyncContract = defineRouteContract({
  method: 'DELETE',
  path,
  params,
  response: { mode: 'json', schema: z.object({ sync: z.null() }) },
})
