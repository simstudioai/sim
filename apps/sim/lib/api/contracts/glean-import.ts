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
  GLEAN_AGENT_STEPS,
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
/** The window searches and counts across every link, so it loads them all. */
const GLEAN_ORGANIZATION_MAX_PAGE_SIZE = 500
/** An admin looks through a whole company's links before starting, and can untick most of them. */
export const GLEAN_ORGANIZATION_MAX_CHANGED_ITEMS = 10_000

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
 * in Sim was left as the person made it. `end_unsure` is a chat that may go on in Glean after what
 * came over, and `items_missing` a project Glean gave only in part. `export_agent` and
 * `rebuild_agent` are the agents the report's `whatsLeft` counts under the same name.
 */
const itemFilter = z.enum([
  ...GLEAN_IMPORT_ITEM_FILTERS,
  'kept_sim_edit',
  'end_unsure',
  'items_missing',
  ...GLEAN_AGENT_STEPS,
])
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

/**
 * Whether the organization gives a personal workspace to members who have none. While it does not,
 * waiting for one is in vain. Those who have one keep it either way.
 */
const personalWorkspacesEnabled = z.boolean()

const importSchema = z.object({
  /**
   * Whether an admin has imports turned on. While they are off nothing new comes over, and what
   * already did, with its report, stays readable.
   */
  enabled: z.boolean(),
  /** How often the person's import runs by itself while `keepImporting` is on. */
  syncIntervalMinutes,
  connection,
  /** A kind that Sim imports but that is turned off for the organization is left out. */
  kinds: z.array(readableKindSchema).max(GLEAN_ITEM_KINDS.length),
  keepImporting: z.boolean(),
  /** Where files and skills land. Null while the person has no personal workspace. */
  personalWorkspaceId: z.string().nullable(),
  personalWorkspacesEnabled,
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
  /** Whether a retry takes it: it failed or its name was taken, and trying again may help. */
  retryable: z.boolean(),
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
  /** Changes with every version the import writes of it; null until it is imported. Only to be sent back. */
  version: z.string().nullable(),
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
 * Starts an import of everything ticked, or tries again the items whose last attempt failed or whose
 * name was taken in Sim: all of them, or the ones named. A retry never touches an unticked item or
 * one deleted in Sim. Returns the run already going, if one is.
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

/**
 * What Glean stopped listing before it ever came over is in none of these counts, nor in the item
 * list: there is nothing of it in Sim, and nothing left to pick.
 */
const reportSectionSchema = sectionCountsSchema.extend({
  /**
   * Items Glean has but did not open when they were last listed, so they may be missing or out of
   * date here. They are asked for again on each import.
   */
  unopened: count,
  /** Sim could not tell which of the section's items the person made, so theirs may be among them. */
  ownersUnknown: z.boolean(),
  /** How the section's new items start, so whether they will come over by themselves. */
  mode,
  /**
   * Items that ticking the whole section picks. What someone else owns is left out, documents and
   * agents aside.
   */
  tickable: count,
  /** How many of those are picked. `selected` also has what someone else owns, ticked by itself. */
  tickableSelected: count,
  /**
   * Items that are picked and in Sim. `imported` also has those unticked since. Neither has what was
   * deleted in Sim, as it is when the report is read.
   */
  importedSelected: count,
  /** Items that are picked, came over and were deleted in Sim since. Restoring one takes it out. */
  deletedInSim: count,
  /**
   * Items worth a retry: they failed, though not for their size, or were skipped because their name
   * was taken in Sim. All are picked and still listed by Glean.
   */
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
  /** Items in Sim that came over with something missing, by note. */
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

/**
 * Takes an agent off one of the lists in the report's `whatsLeft`, because the person is done with
 * it. An exported agent is then left to be rebuilt. A later version from Glean puts it back.
 */
export const finishGleanImportStepContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/glean-import/report/done',
  params,
  body: z.strictObject({
    itemId: id,
    step: z.enum(GLEAN_AGENT_STEPS),
    /** The item's `version` as the person saw it. Refused with 409 when there is a later one. */
    version: z.string().min(1).max(200),
  }),
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})
export type FinishGleanImportStepBody = z.input<
  NonNullable<typeof finishGleanImportStepContract.body>
>

const settingsSchema = z.object({
  /** True once Glean is registered for the organization's members to sign in to. */
  registered: z.boolean(),
  personalWorkspacesEnabled,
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
        /** Members who have ever signed in to Glean, whether or not they have imported yet. */
        connected: count,
        imported: count,
        /** Members yet to import who were not reminded in the last few days. */
        remindable: count,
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

/**
 * The organization's own import, which any of its admins runs with their own sign-in. It brings
 * what everyone in the company can find in Glean, which is listed go links for now. Nothing here
 * ever counts or names an unlisted link.
 */

/** The sections an organization's import can have. */
const organizationSection = z.enum(['go_link'])

/** An admin, or a link's owner. */
const memberSchema = z.object({ userId: z.string(), name: z.string() })

/**
 * Why the organization's run ended as failed. `different_glean_host` is a Glean at another address
 * than before, `not_an_admin` that whoever started it lost the role or left, and
 * `missing_permission` that their Glean sign-in cannot read what there is to import.
 */
const organizationRunError = z.enum([
  'not_registered',
  'not_signed_in',
  'needs_reauth',
  'different_glean_host',
  'not_an_admin',
  'missing_permission',
  'glean_unavailable',
  'stalled',
])

const organizationRunSchema = z.object({
  id: z.string(),
  /** `listing` only looks for what there is; `import` adds what was confirmed. */
  action: z.enum(['listing', 'import']),
  /** `paused` while imports are turned off. It goes on once they are turned on. */
  status: z.enum(SOURCE_IMPORT_RUN_STATUSES),
  error: organizationRunError.nullable(),
  /** Null once their account is deleted. */
  startedBy: memberSchema.nullable(),
  /**
   * Items it is to add, and how many of them it is through with. One that turns out to be gone from
   * Glean, or deleted in Sim, is left out of both. Both are 0 for a listing.
   */
  total: count,
  done: count,
  createdAt: timestamp,
  completedAt: timestamp.nullable(),
})
export type GleanOrganizationRun = z.output<typeof organizationRunSchema>

/**
 * What became of an item the import was for. `brought` is added, or brought up to date if it was in
 * Sim before. `gone` is one Glean stopped listing. `waiting` is one Glean would not give just then.
 */
const organizationOutcome = z.enum([
  'brought',
  'already_in_sim',
  'name_conflict',
  'edited_in_sim',
  'deleted_in_sim',
  'gone',
  'rejected',
  'failed',
  'waiting',
])
export type GleanOrganizationOutcome = z.output<typeof organizationOutcome>

/** Why an admin can start nothing now. */
const organizationBlock = z.enum([
  'imports_off',
  'links_off',
  'not_registered',
  'not_signed_in',
  'needs_reauth',
])
export type GleanOrganizationBlock = z.output<typeof organizationBlock>

/** Why adding an item would not work now. */
const organizationProblem = z.object({
  reason: z.enum([
    'already_in_sim',
    'name_conflict',
    'rejected',
    'edited_in_sim',
    'deleted_in_sim',
  ]),
  /** Sim's own reason, for `rejected`. */
  detail: z.string().max(500).nullable(),
})
export type GleanOrganizationProblem = z.output<typeof organizationProblem>

/** Where the organization's import stands. The same for every admin, `blocked` apart. */
export const getGleanOrganizationImportContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/organization',
  params,
  response: {
    mode: 'json',
    schema: z.object({
      /** Why this admin can start nothing now. */
      blocked: organizationBlock.nullable(),
      /** The listing or import in progress. */
      run: organizationRunSchema.nullable(),
      /** The latest import that ended. Null while another is going, which takes over its items. */
      last: organizationRunSchema
        .extend({
          outcomes: z.array(z.object({ outcome: organizationOutcome, count })).max(20),
        })
        .nullable(),
      /**
       * The listing an import can be started from. Null until one got to its end, and again once a
       * later one is going or was cut short, which changes the items.
       */
      listing: z.string().nullable(),
      /** Why the last look through Glean, by a listing or an import, did not get to its end. */
      listingError: organizationRunError.nullable(),
    }),
  },
})
export type GleanOrganizationImport = z.output<
  typeof getGleanOrganizationImportContract.response.schema
>

const organizationRunResponse = {
  mode: 'json' as const,
  schema: z.object({ run: organizationRunSchema }),
}

/** Looks for what there is to add, and adds nothing. Returns the run already going, if one is. */
export const startGleanOrganizationListingContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/glean-import/organization/listing',
  params,
  response: organizationRunResponse,
})

const organizationPage = {
  params,
  query: z.object({
    section: organizationSection,
    cursor,
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(GLEAN_ORGANIZATION_MAX_PAGE_SIZE)
      .default(GLEAN_IMPORT_PAGE_SIZE),
  }),
}

/**
 * What is not in Sim yet, or has changed in Glean since, newest first. It is all from the state's
 * `listing`, and empty while there is none.
 */
export const listGleanOrganizationItemsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/organization/items',
  ...organizationPage,
  response: {
    mode: 'json',
    schema: z.object({
      items: z
        .array(
          z.object({
            id: z.string(),
            /** As typed in Glean, such as `go/handbook`. */
            name: z.string(),
            /** `{*}` marks where a variable link places what is typed after its name. */
            url: z.string(),
            selected: z.boolean(),
            /** It is in Sim, and this is Glean's newer version. False once it was deleted there. */
            isInSim: z.boolean(),
            /**
             * Who it belongs to in Sim, or will. Null for one not in Sim yet that will be the admin's
             * who starts the import, and for one in Sim whose owner's account is gone.
             */
            owner: memberSchema.nullable(),
            /** Why adding it would not work now. It may be tried all the same. */
            problem: organizationProblem.nullable(),
          })
        )
        .max(GLEAN_ORGANIZATION_MAX_PAGE_SIZE),
      nextCursor: z.string().nullable(),
    }),
  },
})
export type GleanOrganizationItem = z.output<
  typeof listGleanOrganizationItemsContract.response.schema
>['items'][number]

/**
 * Adds what is ticked in a listing. `items` are the ticks that changed, saved only if the import
 * starts. Refused with 409 when the listing is not the latest, or while a run is going.
 */
export const startGleanOrganizationImportContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/glean-import/organization/runs',
  params,
  body: z.strictObject({
    listing: id,
    items: z
      .array(z.strictObject({ id, selected: z.boolean() }))
      .max(GLEAN_ORGANIZATION_MAX_CHANGED_ITEMS)
      .optional(),
  }),
  response: organizationRunResponse,
})
export type StartGleanOrganizationImportBody = z.input<
  NonNullable<typeof startGleanOrganizationImportContract.body>
>

/** What became of each item the latest import was for. Empty while another is going. */
export const listGleanOrganizationResultsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/organization/results',
  ...organizationPage,
  response: {
    mode: 'json',
    schema: z.object({
      items: z
        .array(
          z.object({
            id: z.string(),
            name: z.string(),
            /**
             * Where it leads in Sim or, if it is not there, in Glean. Null for `gone`: it may only
             * have been hidden, so where it led is forgotten.
             */
            url: z.string().nullable(),
            outcome: organizationOutcome,
            detail: z.string().max(500).nullable(),
            /** What was left out of it, if it was brought. */
            notes: z.array(note).max(GLEAN_IMPORT_NOTES.length),
            /** Null when it is not in Sim, or its owner's account is gone. */
            owner: memberSchema.nullable(),
          })
        )
        .max(GLEAN_ORGANIZATION_MAX_PAGE_SIZE),
      nextCursor: z.string().nullable(),
    }),
  },
})
export type GleanOrganizationResult = z.output<
  typeof listGleanOrganizationResultsContract.response.schema
>['items'][number]
