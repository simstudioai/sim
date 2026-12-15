import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import {
  GLEAN_IMPORT_CHOICE_MODES,
  GLEAN_IMPORT_ITEM_FILTERS,
  GLEAN_IMPORT_ITEM_STATUSES,
  GLEAN_IMPORT_RUN_STATUSES,
  GLEAN_IMPORT_RUN_TRIGGERS,
  GLEAN_IMPORT_SECTIONS,
  GLEAN_SIM_OBJECT_TYPES,
} from '@/lib/glean/import/ledger'
import { GLEAN_ITEM_KINDS } from '@/lib/glean/types'

/**
 * The import of one person's Glean content into Sim: connect, preview, import and report for the
 * person, and the shutoff date, pause switch and adoption counts for an organization's admins.
 * Signing in to Glean is the organization's managed MCP sign-in and has its own routes.
 */

const GLEAN_IMPORT_PAGE_SIZE = 50
const GLEAN_IMPORT_MAX_NAMED_ITEMS = 500

const params = z.object({ id: organizationIdSchema })
const cursor = z.string().min(1).max(1024).optional()
const itemId = z.string().min(1).max(128)
const section = z.enum(GLEAN_IMPORT_SECTIONS)

/**
 * Where a person's Glean sign-in stands. `not_registered` is the organization's to fix, the rest
 * are the person's.
 */
const connection = z.enum(['not_registered', 'not_signed_in', 'needs_reauth', 'connected'])

/** Whether a kind can be read with the person's sign-in, and why not when it cannot. */
const readableKindSchema = z.object({
  kind: z.enum(GLEAN_ITEM_KINDS),
  readable: z.boolean(),
  reason: z.string().max(500).nullable(),
})

const sectionCountsSchema = z.object({
  section,
  found: z.number().int().min(0),
  selected: z.number().int().min(0),
  imported: z.number().int().min(0),
  skipped: z.number().int().min(0),
  waiting: z.number().int().min(0),
  failed: z.number().int().min(0),
  /** Seen in Glean but never importable, such as a meeting with only a transcript. */
  notImportable: z.number().int().min(0),
})

const runSchema = z.object({
  id: z.string(),
  trigger: z.enum(GLEAN_IMPORT_RUN_TRIGGERS),
  status: z.enum(GLEAN_IMPORT_RUN_STATUSES),
  sections: z.array(sectionCountsSchema).max(GLEAN_IMPORT_SECTIONS.length),
  /** Why the run as a whole stopped, as a code; null unless it failed. */
  error: z.string().max(200).nullable(),
  createdAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
})
export type GleanImportRun = z.output<typeof runSchema>

const runResponse = { mode: 'json' as const, schema: z.object({ run: runSchema }) }

const importSchema = z.object({
  /** False until an admin has registered Glean and set the shutoff date. */
  available: z.boolean(),
  shutoffAt: z.iso.datetime().nullable(),
  paused: z.boolean(),
  connection,
  kinds: z.array(readableKindSchema).max(GLEAN_ITEM_KINDS.length),
  keepImporting: z.boolean(),
  /** False while the person has no personal workspace for files and skills to land in. */
  hasPersonalWorkspace: z.boolean(),
  latestRun: runSchema.nullable(),
  /** The run in progress, which is also `latestRun`; null when none is. */
  unfinishedRunId: z.string().nullable(),
  firstImportedAt: z.iso.datetime().nullable(),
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
  kind: z.enum(GLEAN_ITEM_KINDS),
  section,
  title: z.string(),
  sourceUrl: z.string().nullable(),
  selected: z.boolean(),
  status: z.enum(GLEAN_IMPORT_ITEM_STATUSES),
  /** True while Glean no longer lists it. Its copy in Sim is kept. */
  gone: z.boolean(),
  /** True when the last attempt failed, which an imported item's status alone does not show. */
  failed: z.boolean(),
  /** Why the last attempt wrote nothing, as a code. */
  reason: z.string().max(100).nullable(),
  detail: z.string().max(500).nullable(),
  /** Short facts from Glean's listing. */
  previewNotes: z.array(z.string().max(500)).max(50),
  /** What the last write left out or changed, as codes. */
  notes: z.array(z.string().max(100)).max(50),
  gleanCreatedAt: z.iso.datetime().nullable(),
  gleanUpdatedAt: z.iso.datetime().nullable(),
  /** What it became in Sim; null until it is imported. */
  simObject: z.object({ type: z.enum(GLEAN_SIM_OBJECT_TYPES), id: z.string() }).nullable(),
  /** The separate copy holding Glean's newer version, beside a file the person edited. */
  conflictObjectId: z.string().nullable(),
  importedAt: z.iso.datetime().nullable(),
})
export type GleanImportItem = z.output<typeof itemSchema>

/** One section's items, newest first, for the preview and the report. */
export const listGleanImportItemsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/items',
  params,
  query: z.object({
    section,
    /** `failed` is every item whose last attempt failed, including an imported one whose update did. */
    filter: z.enum(GLEAN_IMPORT_ITEM_FILTERS).optional(),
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

const nonEmpty = (body: Record<string, unknown>) =>
  Object.values(body).some((value) => value !== undefined)

/**
 * Changes what comes over. A section's mode ticks or unticks all of it and decides how its new
 * items start; `items` ticks or unticks single ones. An item left unticked never comes over.
 */
export const updateGleanImportSelectionContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/organizations/[id]/glean-import/selection',
  params,
  body: z
    .strictObject({
      sections: z
        .array(z.strictObject({ section, mode: z.enum(GLEAN_IMPORT_CHOICE_MODES) }))
        .min(1)
        .max(GLEAN_IMPORT_SECTIONS.length),
      items: z
        .array(z.strictObject({ id: itemId, selected: z.boolean() }))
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
            mode: z.enum(GLEAN_IMPORT_CHOICE_MODES),
            found: z.number().int().min(0),
            selected: z.number().int().min(0),
          })
        )
        .max(GLEAN_IMPORT_SECTIONS.length),
    }),
  },
})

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
      itemIds: z.array(itemId).min(1).max(GLEAN_IMPORT_MAX_NAMED_ITEMS).optional(),
    }),
  ]),
  response: runResponse,
})

export const getGleanImportRunContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/runs/[runId]',
  params: params.extend({ runId: z.string().min(1).max(128) }),
  response: runResponse,
})

const reportSectionSchema = sectionCountsSchema.extend({
  /** Where the section's items landed, such as the person's "From Glean" folder; null when nowhere yet. */
  destination: z
    .object({ type: z.enum(GLEAN_SIM_OBJECT_TYPES), id: z.string().nullable() })
    .nullable(),
  /** Items that came over with something missing, by note. */
  notes: z.array(z.object({ note: z.string().max(100), count: z.number().int().min(1) })).max(50),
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
        lastRunCompletedAt: z.iso.datetime().nullable(),
        /** When the report is deleted: 90 days after the organization's shutoff date. */
        availableUntil: z.iso.datetime().nullable(),
      }),
    }),
  },
})

const settingsSchema = z.object({
  /** True once Glean is registered for the organization's members to sign in to. */
  registered: z.boolean(),
  shutoffAt: z.iso.datetime().nullable(),
  paused: z.boolean(),
  pausedAt: z.iso.datetime().nullable(),
})
export type GleanImportSettings = z.output<typeof settingsSchema>

const settingsResponse = { mode: 'json' as const, schema: z.object({ settings: settingsSchema }) }

export const getGleanImportSettingsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/settings',
  params,
  response: settingsResponse,
})

/** Pausing stops every import in the organization where it stands; resuming carries each one on. */
export const updateGleanImportSettingsContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/organizations/[id]/glean-import/settings',
  params,
  body: z
    .strictObject({ shutoffAt: z.iso.datetime(), paused: z.boolean() })
    .partial()
    .refine(nonEmpty, 'Provide at least one setting'),
  response: settingsResponse,
})

/** Who has connected and imported. Counts only, never anyone's items. */
export const getGleanImportAdoptionContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/adoption',
  params,
  response: {
    mode: 'json',
    schema: z.object({
      adoption: z.object({
        members: z.number().int().min(0),
        connected: z.number().int().min(0),
        imported: z.number().int().min(0),
        notStarted: z.number().int().min(0),
        shutoffAt: z.iso.datetime().nullable(),
        daysLeft: z.number().int().nullable(),
        paused: z.boolean(),
      }),
    }),
  },
})

const adoptionMemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  state: z.enum(['not_started', 'connected', 'imported']),
  lastImportAt: z.iso.datetime().nullable(),
  importedCount: z.number().int().min(0),
  failedCount: z.number().int().min(0),
  keepImporting: z.boolean(),
  lastRemindedAt: z.iso.datetime().nullable(),
})
export type GleanImportAdoptionMember = z.output<typeof adoptionMemberSchema>

export const listGleanImportAdoptionMembersContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/glean-import/adoption/members',
  params,
  query: z.object({
    state: z.enum(['not_started', 'connected', 'imported']).optional(),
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

/** Reminds members who have not imported. Anyone reminded in the last few days is left alone. */
export const remindGleanImportMembersContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/glean-import/adoption/reminders',
  params,
  body: z.strictObject({
    userIds: z.array(z.string().min(1).max(128)).min(1).max(GLEAN_IMPORT_MAX_NAMED_ITEMS),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      reminded: z.number().int().min(0),
      skipped: z.number().int().min(0),
    }),
  },
})
