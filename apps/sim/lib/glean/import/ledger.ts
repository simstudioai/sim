import type { SourceImportChoiceMode } from '@sim/db/schema'
import { GLEAN_ITEM_KINDS, GLEAN_UNREADABLE_REASONS, type GleanItemKind } from '@/lib/glean/types'

/**
 * The value lists of an import's records that only the application holds. The ones every
 * source shares, such as the statuses and modes the database checks, are in `@sim/db/constants`.
 */

/** Where a kind's items are listed when someone else owns them, for the kinds that tell them apart. */
const SHARED_SECTION_OF = { artifact: 'shared_artifact', agent: 'shared_agent' } as const

type GleanImportSharedSection = (typeof SHARED_SECTION_OF)[keyof typeof SHARED_SECTION_OF]

export const GLEAN_IMPORT_SHARED_SECTIONS: readonly GleanImportSharedSection[] =
  Object.values(SHARED_SECTION_OF)

/** The rows of the preview: one per kind, and one more for documents and agents other people own. */
export const GLEAN_IMPORT_SECTIONS = [...GLEAN_ITEM_KINDS, ...GLEAN_IMPORT_SHARED_SECTIONS] as const

export type GleanImportSection = (typeof GLEAN_IMPORT_SECTIONS)[number]

/** The section an item is listed under. Nothing else decides it, so an item is never listed elsewhere. */
export function gleanImportSectionOf(
  kind: GleanItemKind,
  ownedByCaller: boolean
): GleanImportSection {
  const shared: { [K in GleanItemKind]?: GleanImportSharedSection } = SHARED_SECTION_OF
  return (ownedByCaller ? undefined : shared[kind]) ?? kind
}

/** Whether a section holds what other people own. Anything from it comes over once it is ticked. */
export function isSharedSection(section: GleanImportSection): section is GleanImportSharedSection {
  return GLEAN_IMPORT_SHARED_SECTIONS.some((shared) => shared === section)
}

/** The kind of item a section holds. */
export function gleanImportKindOf(section: GleanImportSection): GleanItemKind {
  if (!isSharedSection(section)) return section
  return section === SHARED_SECTION_OF.agent ? 'agent' : 'artifact'
}

/**
 * Kinds that Glean can list as they were some minutes before, so that a change seems undone. What
 * has a later date stands.
 */
const LAGGING_KINDS: ReadonlySet<GleanItemKind> = new Set(['memory', 'project_file'])

export const mayLag = (kind: GleanItemKind): boolean => LAGGING_KINDS.has(kind)

/** How a section's new items start when the person has not said: ticked, except "Shared with you". */
export function defaultGleanImportMode(section: GleanImportSection): SourceImportChoiceMode {
  return isSharedSection(section) ? 'only_selected' : 'all_except_excluded'
}

/** Items, or members, on a page of a list. */
export const GLEAN_IMPORT_PAGE_SIZE = 50
/** An admin's window searches and counts across every link, so it loads them all. */
export const GLEAN_ORGANIZATION_MAX_PAGE_SIZE = 500

/**
 * How often an organization may have Glean imported. Once a day is the most its rate limits leave
 * room for with everyone importing.
 */
export const GLEAN_IMPORT_MIN_INTERVAL_MINUTES = 24 * 60
export const GLEAN_IMPORT_MAX_INTERVAL_MINUTES = 30 * 24 * 60

export const GLEAN_IMPORT_RUN_TRIGGERS = ['preview', 'manual', 'scheduled', 'retry'] as const

export type GleanImportRunTrigger = (typeof GLEAN_IMPORT_RUN_TRIGGERS)[number]

/**
 * Why a run ended as failed. `different_glean_person` and `different_glean_host` are a sign-in to
 * another Glean than before, `not_an_admin` that whoever started the organization's run lost the role
 * or left, `missing_permission` that the sign-in cannot read what there is to import, and
 * `search_off` that the organization no longer has Sim Search, which the import comes with.
 */
export const GLEAN_RUN_ERRORS = [
  'not_registered',
  'not_signed_in',
  'needs_reauth',
  'different_glean_person',
  'different_glean_host',
  'not_an_admin',
  'missing_permission',
  'search_off',
  'glean_unavailable',
  'stalled',
] as const

export type GleanRunError = (typeof GLEAN_RUN_ERRORS)[number]

/** How far a member has come with their import. */
export const GLEAN_ADOPTION_STATES = ['not_started', 'connected', 'imported'] as const

export type GleanAdoptionState = (typeof GLEAN_ADOPTION_STATES)[number]

/** Why an item was left out for good, though nothing went wrong. */
const GLEAN_SKIP_REASONS = [
  /** Sim already holds the same thing, such as a link with this name and destination. */
  'already_in_sim',
  /** A different thing in Sim has its name; the person has to rename one. */
  'name_conflict',
  /** It belongs to someone else, and only documents and agents are copied for a person who is not the owner. */
  'not_owned',
  /** Glean no longer had it, so Sim's was removed too. Only for what follows Glean's deletions. */
  'removed_in_source',
] as const

export type GleanSkipReason = (typeof GLEAN_SKIP_REASONS)[number]

/** The ones the person can put right, so that trying the item again may do better. */
export const GLEAN_FIXABLE_SKIP_REASONS = [
  'name_conflict',
] as const satisfies readonly GleanSkipReason[]

/** Why an item has to wait for a later run. */
export const GLEAN_WAIT_REASONS = [
  'rate_limited',
  'glean_unavailable',
  /** Files land in the person's own workspace, which does not exist yet. */
  'no_personal_workspace',
  /** The organization does not let the person keep files in Sim. */
  'files_off',
  /** Private memory is turned off in Sim. */
  'memory_off',
  /** The person may not use Chat, which is what memory is for. */
  'chat_off',
  /** What Sim remembered of them when they left the organization is still being erased. */
  'memory_erasing',
  /** Sim's memory did not answer, or has an earlier call to finish first. */
  'memory_unavailable',
] as const

export type GleanWaitReason = (typeof GLEAN_WAIT_REASONS)[number]

/** Why an item could not be imported as Glean holds it now. */
export const GLEAN_FAIL_REASONS = [
  ...GLEAN_UNREADABLE_REASONS,
  /** Glean gave no date for something Sim cannot store without one. */
  'missing_date',
  /** Sim refused it, such as a name it does not allow. */
  'rejected',
] as const

export type GleanFailReason = (typeof GLEAN_FAIL_REASONS)[number]

/** Why an item already in Sim was not given Glean's newer version. */
export const GLEAN_EDITED_IN_SIM_REASON = 'edited_in_sim'

/** Every reason an item's record can give for its last attempt writing nothing. */
export const GLEAN_ITEM_REASONS = [
  ...GLEAN_SKIP_REASONS,
  ...GLEAN_WAIT_REASONS,
  ...GLEAN_FAIL_REASONS,
  GLEAN_EDITED_IN_SIM_REASON,
] as const

/** The views of a person's items that the report offers. */
export const GLEAN_IMPORT_ITEM_FILTERS = [
  /** Its last attempt failed. That includes an imported item whose update failed. */
  'failed',
  'waiting',
  'skipped',
] as const

/** What the report says beside an item that did come over. */
export const GLEAN_IMPORT_NOTES = [
  /** The document came over without its comments. */
  'comments_missing',
  /** It links to pages that only open while the person has Glean. */
  'glean_links',
  /** Where a variable link leads without a value was left out, since Sim does not allow it. */
  'default_left_out',
  /** The description was longer than Sim keeps, so its end was cut off. */
  'description_cut',
  /** Glean did not give the agent's instructions, neither as published nor as a draft. */
  'instructions_missing',
  /** Glean lists a change to the chat well after the last message it gave. */
  'end_unsure',
  /** Glean gave the chat without its opening question, or does not mark it as finished. */
  'messages_missing',
  /** Glean counts more in the project than it gave. */
  'items_missing',
] as const

export type GleanImportNote = (typeof GLEAN_IMPORT_NOTES)[number]

/** What is left for the person to do about an agent in Sim, in this order. */
export const GLEAN_AGENT_STEPS = ['export_agent', 'rebuild_agent'] as const

export type GleanAgentStep = (typeof GLEAN_AGENT_STEPS)[number]

/** The steps only the person can take once their import is done. */
export const GLEAN_LEFT_TO_DO = ['share_again', ...GLEAN_AGENT_STEPS] as const

/**
 * How an item remembers that the person is done with a step: beside its notes, which are replaced
 * when a run writes a new version from Glean. What they did is then out of date, so the step comes
 * back by itself. A run that writes nothing leaves it.
 */
export const GLEAN_STEP_DONE = {
  export_agent: 'export_done',
  rebuild_agent: 'rebuild_done',
} as const satisfies Record<GleanAgentStep, string>

/** How an item that has not come over remembers that the person ticked or unticked it by itself. */
export const GLEAN_CHOSEN = 'chosen'
