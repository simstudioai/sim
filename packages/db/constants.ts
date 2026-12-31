/**
 * Database-only constants used in schema definitions and migrations.
 * These constants are independent of application logic to keep migrations container lightweight.
 */

/**
 * Default free credits (in dollars) for new users
 */
export const DEFAULT_FREE_CREDITS = 5

/**
 * Storage limit constants (in GB)
 * Can be overridden via environment variables
 */
export const DEFAULT_FREE_STORAGE_LIMIT_GB = 5
export const DEFAULT_PRO_STORAGE_LIMIT_GB = 50
export const DEFAULT_TEAM_STORAGE_LIMIT_GB = 500
export const DEFAULT_ENTERPRISE_STORAGE_LIMIT_GB = 500

/**
 * Text tag slots for knowledge base documents and embeddings
 */
const TEXT_TAG_SLOTS = ['tag1', 'tag2', 'tag3', 'tag4', 'tag5', 'tag6', 'tag7'] as const

/**
 * Number tag slots for knowledge base documents and embeddings (5 slots)
 */
const NUMBER_TAG_SLOTS = ['number1', 'number2', 'number3', 'number4', 'number5'] as const

/**
 * Date tag slots for knowledge base documents and embeddings (2 slots)
 */
const DATE_TAG_SLOTS = ['date1', 'date2'] as const

/**
 * Boolean tag slots for knowledge base documents and embeddings (3 slots)
 */
const BOOLEAN_TAG_SLOTS = ['boolean1', 'boolean2', 'boolean3'] as const

/**
 * All tag slots combined (for backwards compatibility)
 */
export const TAG_SLOTS = [
  ...TEXT_TAG_SLOTS,
  ...NUMBER_TAG_SLOTS,
  ...DATE_TAG_SLOTS,
  ...BOOLEAN_TAG_SLOTS,
] as const

/** What a meeting recorder does before it starts, so the others in the call know. */
export const MEETING_CALL_NOTICES = ['off', 'remind', 'post'] as const

/** The apps whose call chat a meeting recorder can post its notice in. */
export const MEETING_CALL_SURFACES = ['zoom', 'meet', 'teams'] as const

/**
 * The products that content can be imported from. The database keeps no list of them, so a
 * new one needs no migration.
 */
export const IMPORT_SOURCES = ['glean'] as const

/** Whose an import is: one person's, or the whole organization's, which its admins run. */
export const SOURCE_IMPORT_SCOPES = ['person', 'organization'] as const

/** How an import treats the items of one section that it has not seen before. */
export const SOURCE_IMPORT_CHOICE_MODES = ['all_except_excluded', 'only_selected'] as const

/** An import run that has not finished. An import has at most one. */
export const SOURCE_IMPORT_UNFINISHED_RUN_STATUSES = ['queued', 'running', 'paused'] as const

export const SOURCE_IMPORT_RUN_STATUSES = [
  ...SOURCE_IMPORT_UNFINISHED_RUN_STATUSES,
  'completed',
  'failed',
  'canceled',
] as const

/** What became of one item. Whether its source still lists it is recorded apart. */
export const SOURCE_IMPORT_ITEM_STATUSES = [
  'found',
  'imported',
  'skipped',
  'waiting',
  'failed',
  'deleted_in_sim',
] as const

/** What an imported item can become in Sim. */
export const SOURCE_IMPORT_OBJECT_TYPES = [
  'meeting',
  'workspace_file',
  'workspace_folder',
  'sim_link',
  'memory',
] as const
