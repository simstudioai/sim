import {
  ORGANIZATION_USAGE_BREAKDOWN_DEFAULT_LIMIT,
  ORGANIZATION_USAGE_BREAKDOWN_MAX_LIMIT,
  type OrganizationUsageSource,
  type UsageBreakdownDimension,
  type UsageWindowPreset,
} from '@/lib/api/contracts/organization-usage'

/**
 * Total by construction, so resolving a preset's label needs no fallback — a `Record`
 * over the union cannot miss a case, where a `find` over an array always can.
 */
export const PERIOD_LABELS: Record<UsageWindowPreset, string> = {
  'current-period': 'Current period',
  'previous-period': 'Previous period',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  custom: 'Custom range',
}

export const USAGE_OVERVIEW_TAB = 'overview' as const
export type UsageTab =
  | typeof USAGE_OVERVIEW_TAB
  | 'activity'
  | 'adoption'
  | 'member'
  | 'workspace'
  | 'model'
  | 'byok'

/**
 * Activity ranks retained executions; the member, workspace, and model tabs rank
 * ledger spend. Workflow spend remains within the workspace drill-down because
 * charges from other sources do not carry workflow attribution.
 *
 * BYOK is withheld, not removed: its tab has nothing to show yet. Its dimension, labels, token
 * unit and query work.
 */
export const USAGE_TAB_ORDER: readonly UsageTab[] = [
  USAGE_OVERVIEW_TAB,
  'activity',
  'adoption',
  'member',
  'workspace',
  'model',
]

export const USAGE_TAB_LABELS: Record<UsageTab, string> = {
  overview: 'Overview',
  activity: 'Activity',
  adoption: 'Adoption',
  member: 'Members',
  workspace: 'Workspaces',
  model: 'Models',
  byok: 'BYOK',
}

/** Section heading per view, so a list is never an unlabelled slab of rows. */
export const USAGE_SECTION_LABELS: Record<UsageBreakdownDimension, string> = {
  member: 'Members',
  workspace: 'Workspaces',
  workflow: 'Workflows',
  model: 'Models',
  byok: 'BYOK',
  source: 'Sources',
}

/** Empty-state copy per view, so a quiet dimension says which one it means. */
export const USAGE_TAB_EMPTY_COPY: Record<UsageBreakdownDimension, string> = {
  member: 'No member used credits in this period.',
  workspace: 'No workspace used credits in this period.',
  workflow: 'No workflow ran in this workspace in this period.',
  model: 'No models ran in this period.',
  byok: 'No usage on your own provider keys in this period.',
  source: 'Nothing consumed credits in this period.',
}

/**
 * Rows per breakdown before and after the `Other` row is expanded.
 *
 * Each tab shows the contract default immediately, then can request the contract
 * ceiling by expanding `Other`. A dimension with more than
 * {@link EXPANDED_ROW_COUNT} distinct rows still shows a remainder after expanding.
 */
export const COLLAPSED_ROW_COUNT = ORGANIZATION_USAGE_BREAKDOWN_DEFAULT_LIMIT
export const EXPANDED_ROW_COUNT = ORGANIZATION_USAGE_BREAKDOWN_MAX_LIMIT

export const DEFAULT_USAGE_PRESET = '30d' as const
export const DEFAULT_USAGE_TAB = USAGE_OVERVIEW_TAB

/** Sim Chat's color, shared by its credit layer and the chat-runs chart. */
const USAGE_CHAT_COLOR = 'var(--usage-chat)'

/** The neutral remainder, shared by the credit and outcome stacks. */
const USAGE_OTHER_COLOR = 'var(--usage-other)'

/**
 * The credit chart's layers, bottom-up. Each one owns a fixed color, so a layer keeps
 * its color when a quieter period drops its neighbours — color follows the source,
 * never its rank.
 *
 * Five hues plus a neutral remainder. Legend labels and hover isolation identify
 * each source without relying on color alone.
 */
export const USAGE_SOURCE_CATEGORIES = [
  { id: 'workflow', label: 'Workflows', color: 'var(--usage-workflow)' },
  { id: 'chat', label: 'Sim Chat', color: USAGE_CHAT_COLOR },
  { id: 'enrichment', label: 'Enrichment', color: 'var(--usage-enrichment)' },
  { id: 'knowledge', label: 'Knowledge Base', color: 'var(--usage-knowledge)' },
  { id: 'agent', label: 'Agent block', color: 'var(--usage-agent)' },
  { id: 'other', label: 'Other', color: USAGE_OTHER_COLOR },
] as const

export type UsageSourceCategoryId = (typeof USAGE_SOURCE_CATEGORIES)[number]['id']

/** Total over the ledger's sources, so a new source cannot ship without a layer. */
export const USAGE_SOURCE_CATEGORY: Record<OrganizationUsageSource, UsageSourceCategoryId> = {
  workflow: 'workflow',
  'sim-chat': 'chat',
  mcp_copilot: 'chat',
  mothership_block: 'agent',
  'knowledge-base': 'knowledge',
  enrichment: 'enrichment',
  wand: 'other',
  'voice-input': 'other',
  'voice-output': 'other',
  'api-tool': 'other',
}

export const ACTIVITY_DIMENSION_OPTIONS = [
  { value: 'workspace', label: 'Workspaces' },
  { value: 'workflow', label: 'Workflows' },
  { value: 'member', label: 'Members' },
  { value: 'trigger', label: 'Triggers' },
] as const

export const ACTIVITY_SORT_OPTIONS = [
  { value: 'runs', label: 'Most runs' },
  { value: 'failures', label: 'Most failures' },
  { value: 'duration', label: 'Longest duration' },
] as const
