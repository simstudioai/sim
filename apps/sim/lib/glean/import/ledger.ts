import type {
  GleanImportChoiceMode,
  GleanImportItemStatus,
  GleanImportRunStatus,
} from '@sim/db/schema'
import { GLEAN_ITEM_KINDS, type GleanItemKind, type GleanUnreadableReason } from '@/lib/glean/types'

/**
 * The value lists of an import's records. The database checks the status and mode lists itself, in
 * `packages/db/schema.ts`, which cannot import from here; `SameAs` keeps the two from drifting.
 */
type SameAs<Listed, Stored> = [Listed] extends [Stored]
  ? [Stored] extends [Listed]
    ? Listed
    : never
  : never

/** The row for documents other people own, which the preview calls "Shared with you". */
export const GLEAN_SHARED_SECTION = 'shared_artifact'

/** The rows of the preview: one per kind, and one more for documents other people own. */
export const GLEAN_IMPORT_SECTIONS = [...GLEAN_ITEM_KINDS, GLEAN_SHARED_SECTION] as const

export type GleanImportSection = (typeof GLEAN_IMPORT_SECTIONS)[number]

/** The section an item is listed under. The database holds every item to the same rule. */
export function gleanImportSectionOf(
  kind: GleanItemKind,
  ownedByCaller: boolean
): GleanImportSection {
  return kind === 'artifact' && !ownedByCaller ? GLEAN_SHARED_SECTION : kind
}

export const GLEAN_IMPORT_CHOICE_MODES = ['all_except_excluded', 'only_selected'] as const

export type GleanImportMode = SameAs<
  (typeof GLEAN_IMPORT_CHOICE_MODES)[number],
  GleanImportChoiceMode
>

/** How a section's new items start when the person has not said: ticked, except "Shared with you". */
export function defaultGleanImportMode(section: GleanImportSection): GleanImportMode {
  return section === GLEAN_SHARED_SECTION ? 'only_selected' : 'all_except_excluded'
}

export const GLEAN_IMPORT_ITEM_STATUSES = [
  'found',
  'imported',
  'skipped',
  'waiting',
  'failed',
  'deleted_in_sim',
] as const

export type GleanItemStatus = SameAs<
  (typeof GLEAN_IMPORT_ITEM_STATUSES)[number],
  GleanImportItemStatus
>

export const GLEAN_IMPORT_RUN_STATUSES = [
  'queued',
  'running',
  'paused',
  'completed',
  'failed',
  'canceled',
] as const

export type GleanRunStatus = SameAs<
  (typeof GLEAN_IMPORT_RUN_STATUSES)[number],
  GleanImportRunStatus
>

/** A run that has not finished. A person has at most one. */
export const GLEAN_IMPORT_UNFINISHED_RUN_STATUSES = [
  'queued',
  'running',
  'paused',
] as const satisfies readonly GleanRunStatus[]

export const GLEAN_IMPORT_RUN_TRIGGERS = ['preview', 'manual', 'scheduled', 'retry'] as const

export type GleanImportRunTrigger = (typeof GLEAN_IMPORT_RUN_TRIGGERS)[number]

/** What an imported item can become in Sim. */
export const GLEAN_SIM_OBJECT_TYPES = [
  'meeting',
  'workspace_file',
  'workspace_folder',
  'skill',
  'sim_link',
  'memory',
] as const

export type GleanSimObjectType = (typeof GLEAN_SIM_OBJECT_TYPES)[number]

/** Why an item was left out for good, though nothing went wrong. */
export const GLEAN_SKIP_REASONS = [
  /** Sim already holds the same thing, such as a link with this name and destination. */
  'already_in_sim',
  /** A different thing in Sim has its name; the person has to rename one. */
  'name_conflict',
  /** It belongs to someone else, and only documents are copied for a person who is not the owner. */
  'not_owned',
] as const

export type GleanSkipReason = (typeof GLEAN_SKIP_REASONS)[number]

/** Why an item has to wait for a later run. */
export const GLEAN_WAIT_REASONS = [
  'rate_limited',
  'glean_unavailable',
  /** Files and skills land in the person's own workspace, which does not exist yet. */
  'no_personal_workspace',
] as const

export type GleanWaitReason = (typeof GLEAN_WAIT_REASONS)[number]

/** Why an item could not be imported as Glean holds it now. */
export const GLEAN_FAIL_REASONS = [
  'missing_scope',
  'toolset_disabled',
  'unexpected_shape',
  'too_large',
  /** Glean gave no date for something Sim cannot store without one. */
  'missing_date',
  /** Sim refused it, such as a name it does not allow. */
  'rejected',
] as const satisfies readonly (GleanUnreadableReason | 'missing_date' | 'rejected')[]

export type GleanFailReason = (typeof GLEAN_FAIL_REASONS)[number]

/** The views of a person's items that the report offers. */
export const GLEAN_IMPORT_ITEM_FILTERS = [
  /** It has a Sim object, whatever happened to it later. */
  'imported',
  /** Its last attempt failed. That includes an imported item whose update failed. */
  'failed',
  'waiting',
  'skipped',
  'deleted_in_sim',
] as const

export type GleanImportItemFilter = (typeof GLEAN_IMPORT_ITEM_FILTERS)[number]

/** Why an item already in Sim was not given Glean's newer version. */
export const GLEAN_EDITED_IN_SIM_REASON = 'edited_in_sim'

export type GleanItemReason =
  | GleanSkipReason
  | GleanWaitReason
  | GleanFailReason
  | typeof GLEAN_EDITED_IN_SIM_REASON

/** What the report says beside an item that did come over. */
export const GLEAN_IMPORT_NOTES = [
  /** The document came over without its comments. */
  'comments_missing',
  /** Glean had no file to export, so it came over as Markdown. */
  'layout_lost',
  /** It links to pages that stop opening when Glean shuts off. */
  'glean_links',
] as const

export type GleanImportNote = (typeof GLEAN_IMPORT_NOTES)[number]
