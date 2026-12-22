import type { sourceImport } from '@sim/db/schema'
import { z } from 'zod'
import { GLEAN_IMPORT_SECTIONS } from '@/lib/glean/import/ledger'
import { GLEAN_ITEM_KINDS, type GleanItemKind } from '@/lib/glean/types'

/** What a run and an import remember between steps, as their JSON columns hold it. */

const kind = z.enum(GLEAN_ITEM_KINDS)
const section = z.enum(GLEAN_IMPORT_SECTIONS)
const count = z.number().int().min(0)
const instant = z.iso.datetime()

const listingSchema = z.object({
  kind,
  startedAt: instant,
  /** Asked of Glean on every page, so a listing taken up later stays the same listing. */
  since: instant.optional(),
  cursor: z.string().optional(),
  /** Pages in a row with nothing on them that this run had not seen. */
  stalePages: count.default(0),
  /** Times Glean refused the cursor and the listing began again. */
  restarts: count.default(0),
  /** False once a page left items out, which can then not be told from deleted ones. */
  full: z.boolean().default(true),
  /** Sections Glean has named an item of, whether or not there was room for it. */
  sections: z.array(section).default([]),
  /** Items Glean has but did not open, which may be missing or out of date because of it. */
  unopened: count.default(0),
  /** Glean did not show which of them the person made, so all are listed as someone else's. */
  ownersUnknown: z.boolean().default(false),
  /** Seen in Glean but never coming over, by section. */
  notImportable: z.partialRecord(section, count).default({}),
  /** Set once the listing got to its end, while Glean is asked about each item it left out. */
  check: z
    .object({
      /** The last item asked about, in the order of their IDs. */
      afterId: z.string(),
      /** Whether Glean did not answer for some, so that they may be gone or not. */
      unproven: z.boolean(),
    })
    .optional(),
})
export type GleanListing = z.output<typeof listingSchema>

/** A listing of which nothing has been read yet. */
export function newListing(kind: GleanItemKind, startedAt: Date): GleanListing {
  return listingSchema.parse({ kind, startedAt: startedAt.toISOString() })
}

const jobSchema = z.object({
  listing: listingSchema.optional(),
  listed: z.boolean().default(false),
  waits: count.default(0),
  resumeAt: instant.optional(),
})

const progressSchema = z.object({
  /** Unfinished types share the run lease, never a cursor or retry budget. */
  jobs: z.partialRecord(kind, jobSchema).default({}),
  /** Kinds this run is through with. */
  done: z.array(kind).default([]),
  /** Earlier workers stored the active type at the top level. */
  listing: listingSchema.nullable().default(null),
  listed: kind.nullable().default(null),
  /** Kinds that could not be processed to the end. */
  unlisted: z.array(kind).default([]),
  /** The only items a retry of named ones may touch. */
  retryIds: z.array(z.string()).optional(),
  /** Consecutive waits opening Glean. */
  waits: count.default(0),
  resumeAt: instant.optional(),
  /** Times a worker took the run up since it last got anywhere. */
  claims: count.default(0),
  notImportable: z.partialRecord(section, count).default({}),
})
export type GleanRunProgress = z.output<typeof progressSchema>

export function readProgress(stored: unknown): GleanRunProgress {
  const progress = progressSchema.parse(stored)
  const { listing, listed, waits } = progress
  const active = listing?.kind ?? listed
  if (!active) return progress
  return withJob({ ...progress, listing: null, listed: null, waits: 0 }, active, {
    listing: listing ?? undefined,
    listed: listed === active,
    waits,
  })
}

export function withJob(
  progress: GleanRunProgress,
  kind: GleanItemKind,
  change: Partial<z.output<typeof jobSchema>>
): GleanRunProgress {
  const job = { listed: false, waits: 0, ...progress.jobs[kind], ...change }
  return { ...progress, jobs: { ...progress.jobs, [kind]: job } }
}

const sectionCountsSchema = z.object({
  found: count,
  selected: count,
  imported: count,
  skipped: count,
  waiting: count,
  failed: count,
  notImportable: count,
})

const countsSchema = z.partialRecord(section, sectionCountsSchema)
export type GleanRunCounts = z.output<typeof countsSchema>

export function readCounts(stored: unknown): GleanRunCounts {
  return countsSchema.parse(stored)
}

const discoveryStateSchema = z.partialRecord(
  kind,
  z.object({
    /** When the last complete listing began: the next one can ask for what changed since. */
    listedAt: instant,
    /** When the last one that left nothing out began. */
    fullyListedAt: instant.optional(),
    /** What the last listing that reached its end could not open, complete or not. */
    unopened: count.default(0),
    /** Whether that listing could tell which items the person made. */
    ownersUnknown: z.boolean().default(false),
    notImportable: z.partialRecord(section, count).default({}),
  })
)
export type GleanDiscoveryState = z.output<typeof discoveryStateSchema>

export function readDiscoveryState(stored: unknown): GleanDiscoveryState {
  return discoveryStateSchema.parse(stored)
}

export type GleanImportRow = typeof sourceImport.$inferSelect
