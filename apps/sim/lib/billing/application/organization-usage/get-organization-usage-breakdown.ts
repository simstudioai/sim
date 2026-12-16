import { defineAuthorizedOrganizationUsageUseCase } from '@/lib/billing/application/organization-usage/authorized-organization-usage-use-case'
import {
  requireBoundedUsageWindow,
  UsageBreakdownTooLargeError,
} from '@/lib/billing/application/organization-usage/limits'
import { organizationUsageOperations } from '@/lib/billing/application/organization-usage/operations'
import {
  foldUsageBreakdown,
  mergeRowsByKey,
  rankUsageRows,
  resolveUsageAnalyticsWindow,
  USAGE_NULL_KEY_LABELS,
  type UsageAnalyticsWindow,
  type UsageBreakdownDimension,
  type UsageGroupRow,
  type UsageWindowPreset,
} from '@/lib/billing/core/usage-analytics'
import {
  readUsageEntities,
  readUsageGroups,
  type UsageEntity,
} from '@/lib/billing/core/usage-analytics-queries'
import type { BillingEntity } from '@/lib/billing/core/usage-log'
import { apportionCredits, dollarsToCredits } from '@/lib/billing/credits/conversion'
import {
  BILLING_USAGE_LOG_SOURCE_LABELS,
  type InternalUsageLogSource,
  toBillingUsageLogSource,
} from '@/lib/billing/usage-sources'
import { isAutoModel, SIM_AUTO_MODEL_ID } from '@/providers/model-lookup'
import { getProviderFromModel, PROVIDER_DEFINITIONS } from '@/providers/models'

export interface OrganizationUsageBreakdownInput {
  organizationId: string
  maxWindowDays?: number
  dimension: UsageBreakdownDimension
  preset: UsageWindowPreset
  startDate?: Date
  endDate?: Date
  /** Viewer calendar, so a date-only custom bound means midnight there. */
  timezone?: string
  /** Narrows to one workspace, for the Workspaces drill-down. */
  workspaceId?: string
  limit: number
  maxGroupedRows?: number
}

interface OrganizationUsageBreakdownRow {
  id: string
  label: string
  credits: number
  events: number
  share: number
  providerId?: string
  tokens?: number
  /** Member rows only, when the member has one. */
  image?: string
}

export interface OrganizationUsageBreakdownResult {
  dimension: UsageBreakdownDimension
  rows: OrganizationUsageBreakdownRow[]
  other: { credits: number; events: number; rowCount: number; tokens: number }
  totalCredits: number
}

/** Entity-backed dimensions need a second lookup to turn ids into names. */
const NAMED_DIMENSIONS = new Set<UsageBreakdownDimension>(['member', 'workspace', 'workflow'])

/** How the usage panel names sim-auto, in the model and BYOK dimensions alike. */
const SIM_AUTO_LABEL = 'Auto'

/**
 * The registry's own display name, not a second hand-written table.
 *
 * A local map had eleven of the registry's twenty-two providers, so anything newer
 * — `zai`, `kimi`, `vertex` — surfaced as a raw lowercase id. This is a server
 * module, so reading the registry costs nothing a client bundle would pay for.
 */
function providerLabel(providerId: string): string {
  if (providerId === SIM_AUTO_MODEL_ID) return SIM_AUTO_LABEL
  return PROVIDER_DEFINITIONS[providerId]?.name ?? providerId
}

/**
 * The provider a model's usage is attributed to, for its mark in the model dimension and its
 * row in the BYOK dimension. sim-auto has no provider of its own, so it keeps its own key
 * instead of the registry's Ollama default.
 */
function usageProviderId(model: string): string {
  return isAutoModel(model) ? SIM_AUTO_MODEL_ID : getProviderFromModel(model)
}

interface BuildUsageBreakdownArgs {
  entity: BillingEntity
  window: UsageAnalyticsWindow
  timezone: string
  dimension: UsageBreakdownDimension
  workspaceId?: string
  limit: number
  /** The public API's bound on how many groups a window may have. */
  maxGroupedRows?: number
}

/**
 * A dimension's ranked list for a resolved window: grouped, re-keyed onto what the
 * panel displays, named, folded to `limit` rows plus a remainder, and apportioned so
 * the rows and the remainder add up. The one pipeline every ranked list uses, the
 * overview's member card included.
 */
export async function buildUsageBreakdown({
  entity,
  window,
  timezone,
  dimension,
  workspaceId,
  limit,
  maxGroupedRows,
}: BuildUsageBreakdownArgs): Promise<OrganizationUsageBreakdownResult> {
  const raw = await readUsageGroups({
    entity,
    window,
    timezone,
    dimension,
    workspaceId,
    maxRows: maxGroupedRows,
  })
  if (maxGroupedRows !== undefined && raw.length > maxGroupedRows) {
    throw new UsageBreakdownTooLargeError()
  }

  /**
   * Re-key onto what the panel actually displays before ranking.
   *
   * Two dimensions are coarser than their SQL grouping column: `source` shows one
   * "Sim Chat" row for the ledger's `copilot` *and* `workspace-chat`, and `byok`
   * shows one row per provider rather than per model. Ranking the raw rows would
   * render the same label twice with the total split between them.
   */
  const rows: UsageGroupRow[] =
    dimension === 'source'
      ? mergeRowsByKey(raw, (key) =>
          key ? toBillingUsageLogSource(key as InternalUsageLogSource) : null
        )
      : dimension === 'byok'
        ? mergeRowsByKey(raw, (key) => (key ? usageProviderId(key) : null))
        : raw

  const totalCost = rows.reduce((sum, row) => sum + row.cost, 0)

  /**
   * Names are hydrated for the surviving keys only — joining inside the aggregate
   * would break the index-only scan the member dimension depends on.
   *
   * Cut with the fold's own ranking, so the rows read here are exactly the rows it
   * keeps: the breakdown query only groups, and Postgres returns its aggregate in
   * arbitrary order. The ranking breaks ties by key, never by a name not yet read, so
   * the read is bounded by `limit` however large a tie at the cutoff.
   */
  const rankBy = dimension === 'byok' ? 'tokens' : 'cost'
  const rankedIds = rankUsageRows(rows, rankBy)
    .slice(0, limit)
    .map((row) => row.key)
    .filter((key): key is string => Boolean(key))
  const entities = NAMED_DIMENSIONS.has(dimension)
    ? await readUsageEntities(dimension, rankedIds)
    : new Map<string, UsageEntity>()

  const labelFor = (key: string | null): string => {
    if (!key) return USAGE_NULL_KEY_LABELS[dimension]
    if (dimension === 'source') {
      return BILLING_USAGE_LOG_SOURCE_LABELS[key as keyof typeof BILLING_USAGE_LOG_SOURCE_LABELS]
    }
    if (dimension === 'byok') return providerLabel(key)
    if (dimension === 'model') return isAutoModel(key) ? SIM_AUTO_LABEL : key
    // Retain the id if its name is unavailable, including stale cached attribution.
    return entities.get(key)?.name ?? key
  }

  // BYOK is denominated in tokens and every row costs zero, so ranking it by cost
  // would order the list alphabetically and call the result "top providers".
  const fold = foldUsageBreakdown(rows, totalCost, labelFor, limit, rankBy)
  const tokensByKey = new Map(
    rows.map((row) => [row.key ?? '', (row.inputTokens ?? 0) + (row.outputTokens ?? 0)])
  )
  const isModelDimension = dimension === 'model' || dimension === 'byok'

  /**
   * One apportionment across the visible rows and the remainder together.
   *
   * Converting each row independently rounds each one, so with sub-credit
   * fractions the rows and `Other` no longer add up — which defeats the entire
   * reason `Other` is rendered. Largest-remainder over the whole set is what
   * `apportionCredits` is for, and it is the same routine the per-log credit
   * costs use, so a row cannot read differently here than in the event list.
   *
   * Keyed positionally: a row id may be `''` for a null grouping key, and any
   * id could otherwise collide with the remainder's own key.
   */
  const apportioned = apportionCredits([
    ...fold.rows.map((row, index) => ({ key: `row:${index}` as const, dollars: row.cost })),
    { key: 'other' as const, dollars: fold.other.cost },
  ])

  return {
    dimension: dimension,
    rows: fold.rows.map((row, index) => {
      const tokens = tokensByKey.get(row.id) ?? 0
      const image = entities.get(row.id)?.image
      return {
        id: row.id,
        label: row.label,
        credits: apportioned[`row:${index}`] ?? 0,
        events: row.events,
        share: row.share,
        ...(isModelDimension && tokens > 0 ? { tokens } : {}),
        ...(dimension === 'byok' ? { providerId: row.id } : {}),
        ...(dimension === 'model' && row.id ? { providerId: usageProviderId(row.id) } : {}),
        ...(image ? { image } : {}),
      }
    }),
    other: {
      credits: apportioned.other ?? 0,
      events: fold.other.events,
      rowCount: fold.other.rowCount,
      /**
       * The omitted rows' tokens, so the BYOK tab still accounts for providers
       * past the visible limit instead of hiding them behind an em dash.
       */
      tokens: fold.other.tokens,
    },
    /**
     * The scope total, which the rows need not sum to: the workflow dimension is
     * explicitly the workflow-attributed subset of it. Where they do sum to it —
     * every other dimension — the apportionment above lands on this exact figure,
     * because it derives its target from the same dollar sum.
     */
    totalCredits: dollarsToCredits(fold.totalCost),
  }
}

export const getOrganizationUsageBreakdown = defineAuthorizedOrganizationUsageUseCase({
  operation: organizationUsageOperations.readBreakdown,
  organizationId: (input: OrganizationUsageBreakdownInput) => input.organizationId,
  async execute({ input, context }): Promise<OrganizationUsageBreakdownResult> {
    const window = resolveUsageAnalyticsWindow({
      preset: input.preset,
      period: context.period,
      customStart: input.startDate,
      customEnd: input.endDate,
      timezone: input.timezone,
    })
    requireBoundedUsageWindow(window, input.maxWindowDays)
    return buildUsageBreakdown({
      entity: context.billingEntity,
      window,
      timezone: input.timezone ?? 'UTC',
      dimension: input.dimension,
      workspaceId: input.workspaceId,
      limit: input.limit,
      maxGroupedRows: input.maxGroupedRows,
    })
  },
})
