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

/** Where a meeting that was not recorded in Sim can come from. */
export const MEETING_IMPORT_SOURCES = ['glean'] as const

/** How a Glean import treats the items of one section that it has not seen before. */
export const GLEAN_IMPORT_CHOICE_MODES = ['all_except_excluded', 'only_selected'] as const

/** A Glean import run that has not finished. A person has at most one. */
export const GLEAN_IMPORT_UNFINISHED_RUN_STATUSES = ['queued', 'running', 'paused'] as const

export const GLEAN_IMPORT_RUN_STATUSES = [
  ...GLEAN_IMPORT_UNFINISHED_RUN_STATUSES,
  'completed',
  'failed',
  'canceled',
] as const

/** What became of one Glean item. Whether Glean still lists it is recorded apart. */
export const GLEAN_IMPORT_ITEM_STATUSES = [
  'found',
  'imported',
  'skipped',
  'waiting',
  'failed',
  'deleted_in_sim',
] as const

/** The Glean item kind whose items are listed apart when someone else owns them, and where. */
export const GLEAN_IMPORT_SHARED_KIND = 'artifact'
export const GLEAN_IMPORT_SHARED_SECTION = 'shared_artifact'

/** What an imported Glean item can become in Sim. */
export const GLEAN_IMPORT_OBJECT_TYPES = [
  'meeting',
  'workspace_file',
  'workspace_folder',
  'skill',
  'sim_link',
  'memory',
] as const
