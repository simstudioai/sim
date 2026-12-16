import {
  SOURCE_IMPORT_CHOICE_MODES,
  SOURCE_IMPORT_ITEM_STATUSES,
  SOURCE_IMPORT_OBJECT_TYPES,
  SOURCE_IMPORT_RUN_STATUSES,
} from '@sim/db/constants'
import { z } from 'zod'
import { MAX_ID_LENGTH, organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import {
  GLEAN_IMPORT_ITEM_FILTERS,
  GLEAN_IMPORT_MAX_INTERVAL_MINUTES,
  GLEAN_IMPORT_MIN_INTERVAL_MINUTES,
  GLEAN_IMPORT_NOTES,
  GLEAN_IMPORT_RUN_TRIGGERS,
  GLEAN_IMPORT_SECTIONS,
  GLEAN_ITEM_REASONS,
} from '@/lib/glean/import/ledger'
import { GLEAN_ITEM_KINDS } from '@/lib/glean/types'

/**
 * The import of one person's Glean content into Sim: connect, preview, import and report for the
 * person, and the on/off switch, schedule and adoption counts for an organization's admins.
 * Signing in to Glean is the organization's managed MCP sign-in and has its own routes.
 */

const GLEAN_IMPORT_PAGE_SIZE = 50
const GLEAN_IMPORT_MAX_NAMED_ITEMS = 500

const params = z.object({ id: organizationIdSchema })
const cursor = z.string().min(1).max(1024).optional()
const id = z.string().min(1).max(MAX_ID_LENGTH)
const count = z.number().int().min(0)
const timestamp = z.iso.datetime()
const syncIntervalMinutes = z
  .number()
  .int()
  .min(GLEAN_IMPORT_MIN_INTERVAL_MINUTES)
  .max(GLEAN_IMPORT_MAX_INTERVAL_MINUTES)
const section = z.enum(GLEAN_IMPORT_SECTIONS)
const kind = z.enum(GLEAN_ITEM_KINDS)
const mode = z.enum(SOURCE_IMPORT_CHOICE_MODES)
const objectType = z.enum(SOURCE_IMPORT_OBJECT_TYPES)
const note = z.enum(GLEAN_IMPORT_NOTES)

/**
 * The views of a person's items. `kept_sim_edit` is an item Glean has changed since, while the one
 * in Sim was left as the person made it.
 */
const itemFilter = z.enum([...GLEAN_IMPORT_ITEM_FILTERS, 'kept_sim_edit'])
export type GleanImportItemView = z.output<typeof itemFilter>

/**
 * Where a person's Glean sign-in stands. `not_registered` is the organization's to fix, the rest
 * are the person's.
 */
const connection = z.enum(['not_registered', 'not_signed_in', 'needs_reauth', 'connected'])

/** Whether a kind can be read with the person's sign-in, and why not when it cannot. */
const readableKindSchema = z.object({
  kind,
  readable: z.boolean(),
  reason: z.string().max(500).nullable(),
})

const sectionCountsSchema = z.object({
  section,
  found: count,
  selected: count,
  imported: count,
  skipped: count,
  waiting: count,
  failed: count,
  /** Seen in Glean but never importable, such as a meeting with only a transcript. */
  notImportable: count,
})

const runSchema = z.object({
  id: z.string(),
  trigger: z.enum(GLEAN_IMPORT_RUN_TRIGGERS),
  status: z.enum(SOURCE_IMPORT_RUN_STATUSES),
  sections: z.array(sectionCountsSchema).max(GLEAN_IMPORT_SECTIONS.length),
  /** Why the run as a whole stopped, as a code; null unless it failed. */
  error: z.string().max(200).nullable(),
  createdAt: timestamp,
  startedAt: timestamp.nullable(),
  completedAt: timestamp.nullable(),
})
export type GleanImportRun = z.output<typeof runSchema>

const runResponse = { mode: 'json' as const, schema: z.object({ run: runSchema }) }

const importSchema = z.object({
  /**
   * Whether an admin has imports turned on. While they are off nothing new comes over, and what
   * already did, with its report, stays readable.
   */
  enabled: z.boolean(),
  /** How often the person's import runs by itself while `keepImporting` is on. */
  syncIntervalMinutes,
  connection,
  kinds: z.array(readableKindSchema).max(GLEAN_ITEM_KINDS.length),
  keepImporting: z.boolean(),
  /** False while the person has no personal workspace for files and skills to land in. */
  hasPersonalWorkspace: z.boolean(),
  /** A queued, running or paused one is the run in progress. */
  latestRun: runSchema.nullable(),
  firstImportedAt: timestamp.nullable(),
})
export type GleanImport = z.output<typeof importSchema>

export const getGleanImportContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import',
  params,
  response: { mode: 'json', schema: z.object({ import: importSchema }) },
})

/** Lists the person's Glean without reading or writing anything. Returns the run already going, if one is. */
export const startGleanImportPreviewContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/glean-import/preview',
  params,
  response: runResponse,
})

const itemSchema = z.object({
  id: z.string(),
  kind,
  section,
  title: z.string(),
  sourceUrl: z.string().nullable(),
  selected: z.boolean(),
  status: z.enum(SOURCE_IMPORT_ITEM_STATUSES),
  /** True while Glean no longer lists it. Its copy in Sim is kept. */
  gone: z.boolean(),
  /** True when the last attempt failed, which an imported item's status alone does not show. */
  failed: z.boolean(),
  /** Why the last attempt wrote nothing. */
  reason: z.enum(GLEAN_ITEM_REASONS).nullable(),
  detail: z.string().max(500).nullable(),
  /** Short facts from Glean's listing. */
  previewNotes: z.array(z.string().max(500)).max(50),
  /** What the last write left out. */
  notes: z.array(note).max(GLEAN_IMPORT_NOTES.length),
  sourceCreatedAt: timestamp.nullable(),
  sourceUpdatedAt: timestamp.nullable(),
  /** What it became in Sim; null until it is imported. */
  simObject: z.object({ type: objectType, id: z.string() }).nullable(),
  /** The separate copy holding Glean's newer version, beside a file the person edited. */
  conflictObjectId: z.string().nullable(),
  importedAt: timestamp.nullable(),
})
export type GleanImportItem = z.output<typeof itemSchema>

/** One section's items, newest first, for the preview and the report. */
export const listGleanImportItemsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/items',
  params,
  query: z.object({
    section,
    filter: itemFilter.optional(),
    /** Matches any part of the title, whatever its case. */
    search: z.string().trim().min(1).max(200).optional(),
    cursor,
  }),
  response: {
    mode: 'json',
    schema: z.object({
      items: z.array(itemSchema).max(GLEAN_IMPORT_PAGE_SIZE),
      nextCursor: z.string().nullable(),
    }),
  },
})
export type GleanImportItemsQuery = z.input<NonNullable<typeof listGleanImportItemsContract.query>>

const nonEmpty = (body: Record<string, unknown>) =>
  Object.values(body).some((value) => value !== undefined)

/**
 * Changes what comes over. A section's mode ticks or unticks all of it and decides how its new
 * items start; `items` ticks or unticks single ones. An item left unticked never comes over.
 * Unticking a section's last item sets its mode to `only_selected`, unless the request gives one.
 */
export const updateGleanImportSelectionContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/organizations/[id]/glean-import/selection',
  params,
  body: z
    .strictObject({
      sections: z
        .array(z.strictObject({ section, mode: mode }))
        .min(1)
        .max(GLEAN_IMPORT_SECTIONS.length),
      items: z
        .array(z.strictObject({ id: id, selected: z.boolean() }))
        .min(1)
        .max(GLEAN_IMPORT_MAX_NAMED_ITEMS),
      keepImporting: z.boolean(),
    })
    .partial()
    .refine(nonEmpty, 'Provide at least one change'),
  response: {
    mode: 'json',
    schema: z.object({
      keepImporting: z.boolean(),
      sections: z
        .array(
          z.object({
            section,
            mode: mode,
            found: count,
            selected: count,
          })
        )
        .max(GLEAN_IMPORT_SECTIONS.length),
    }),
  },
})
export type UpdateGleanImportSelectionBody = z.input<
  NonNullable<typeof updateGleanImportSelectionContract.body>
>

/**
 * Starts an import of everything ticked, or tries again the items whose last attempt failed: all of
 * them, or the ones named. A retry never touches an unticked item or one deleted in Sim. Returns
 * the run already going, if one is.
 */
export const startGleanImportRunContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/glean-import/runs',
  params,
  body: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('import') }),
    z.strictObject({
      action: z.literal('retry'),
      ids: z.array(id).min(1).max(GLEAN_IMPORT_MAX_NAMED_ITEMS).optional(),
    }),
  ]),
  response: runResponse,
})
export type StartGleanImportRunBody = z.input<NonNullable<typeof startGleanImportRunContract.body>>

export const getGleanImportRunContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/runs/[runId]',
  params: params.extend({ runId: id }),
  response: runResponse,
})

const reportSectionSchema = sectionCountsSchema.extend({
  /**
   * Items Glean has but did not open when they were last listed, so they may be missing or out of
   * date here. They are asked for again on each import.
   */
  unopened: count,
  /** How the section's new items start, so whether they will come over by themselves. */
  mode,
  /** Items that ticking the whole section picks. What someone else owns is left out, documents aside. */
  tickable: count,
  /** How many of those are picked. `selected` also has what someone else owns, ticked by itself. */
  tickableSelected: count,
  /** Items that are picked and in Sim. `imported` also has those unticked since. */
  importedSelected: count,
  /** Failed items worth a retry: picked, still listed by Glean, and not failed for their size. */
  retryable: count,
  /**
   * Items the person picked that no import has got to yet and Glean still lists. One it got to is in
   * `imported`, `skipped`, `waiting` or `failed` instead.
   */
  notSynced: count,
  /** Items Glean has changed since, while the one in Sim was left as the person made it. */
  keptSimEdit: count,
  /** How many of those have Glean's newer version in a separate copy beside them. */
  separateCopies: count,
  /** Where the section's items landed, such as the person's "From Glean" folder; null when nowhere yet. */
  destination: z
    .object({
      type: objectType,
      /** The folder; null when it is gone, cannot be opened, or the items are not in one. */
      id: z.string().nullable(),
      /** The workspace the folder is in. Null exactly when `id` is. */
      workspaceId: z.string().nullable(),
    })
    .nullable(),
  /** Items that came over with something missing, by note. */
  notes: z.array(z.object({ note, count })).max(GLEAN_IMPORT_NOTES.length),
})

/**
 * What Sim found in the person's Glean and what became of it. It says nothing about what Glean did
 * not return. `whatsLeft` counts the steps only the person can take, by code.
 */
export const getGleanImportReportContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/report',
  params,
  response: {
    mode: 'json',
    schema: z.object({
      report: z.object({
        sections: z.array(reportSectionSchema).max(GLEAN_IMPORT_SECTIONS.length),
        whatsLeft: z
          .array(z.object({ action: z.string().max(100), count: z.number().int().min(1) }))
          .max(50),
        lastRunCompletedAt: timestamp.nullable(),
      }),
    }),
  },
})
export type GleanImportReport = z.output<
  typeof getGleanImportReportContract.response.schema
>['report']

const settingsSchema = z.object({
  /** True once Glean is registered for the organization's members to sign in to. */
  registered: z.boolean(),
  /** Whether members can import. Signing in to Glean and searching it have their own settings. */
  enabled: z.boolean(),
  syncIntervalMinutes,
})
export type GleanImportSettings = z.output<typeof settingsSchema>

const settingsResponse = { mode: 'json' as const, schema: z.object({ settings: settingsSchema }) }

export const getGleanImportSettingsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/settings',
  params,
  response: settingsResponse,
})

/**
 * Turning imports off stops every one in the organization where it stands; turning them on carries
 * each one on. Neither signs anyone out of Glean.
 */
export const updateGleanImportSettingsContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/organizations/[id]/glean-import/settings',
  params,
  body: z
    .strictObject({ enabled: z.boolean(), syncIntervalMinutes })
    .partial()
    .refine(nonEmpty, 'Provide at least one setting'),
  response: settingsResponse,
})
export type UpdateGleanImportSettingsBody = z.input<
  NonNullable<typeof updateGleanImportSettingsContract.body>
>

/** Who has connected and imported. Counts only, never anyone's items. */
export const getGleanImportAdoptionContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/adoption',
  params,
  response: {
    mode: 'json',
    schema: z.object({
      adoption: z.object({
        members: count,
        /** Members who have signed in to Glean, whether or not they have imported yet. */
        connected: count,
        imported: count,
        enabled: z.boolean(),
        /** Whether Glean is set up. Nobody can connect, or be reminded to, until it is. */
        registered: z.boolean(),
      }),
    }),
  },
})

const adoptionState = z.enum(['not_started', 'connected', 'imported'])

const adoptionMemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  state: adoptionState,
  lastImportAt: timestamp.nullable(),
  importedCount: count,
  failedCount: count,
  keepImporting: z.boolean(),
  lastRemindedAt: timestamp.nullable(),
})
export type GleanImportAdoptionMember = z.output<typeof adoptionMemberSchema>

export const listGleanImportAdoptionMembersContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/adoption/members',
  params,
  query: z.object({
    state: adoptionState.optional(),
    cursor,
  }),
  response: {
    mode: 'json',
    schema: z.object({
      members: z.array(adoptionMemberSchema).max(GLEAN_IMPORT_PAGE_SIZE),
      nextCursor: z.string().nullable(),
    }),
  },
})

/**
 * Reminds members who have not imported: the named ones, or, when nobody is named, as many as one
 * request takes of all of them. Anyone reminded in the last few days is left alone, so asking again
 * while `hasMore` is true reaches the rest.
 */
export const remindGleanImportMembersContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/glean-import/adoption/reminders',
  params,
  body: z.strictObject({
    userIds: z.array(id).min(1).max(GLEAN_IMPORT_MAX_NAMED_ITEMS).optional(),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      reminded: count,
      /**
       * Left alone. When nobody is named, these are the members yet to import who were reminded in the
       * last few days, an earlier request of the same round included: show the first answer's.
       */
      skipped: count,
      hasMore: z.boolean(),
    }),
  },
})
