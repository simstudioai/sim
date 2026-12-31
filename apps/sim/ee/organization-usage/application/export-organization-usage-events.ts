import { AuditAction, AuditResourceType } from '@sim/audit'
import {
  resolveUsageAnalyticsWindow,
  usageWindowLedgerFilter,
  type UsageWindowPreset,
} from '@/lib/billing/core/usage-analytics'
import { getBillingEntityUsageLogs } from '@/lib/billing/core/usage-log'
import { CREDIT_MULTIPLIER } from '@/lib/billing/credits/conversion'
import type { InternalUsageLogSource } from '@/lib/billing/usage-sources'
import { defineAuthorizedOrganizationUsageUseCase } from '@/ee/organization-usage/application/authorized-organization-usage-use-case'
import { organizationUsageOperations } from '@/ee/organization-usage/application/operations'

/**
 * Circuit breaker, not a UX boundary. An enterprise ledger is genuinely large, so
 * hitting the cap truncates and says so rather than failing the download.
 */
const USAGE_EXPORT_SAFETY_CAP = 100_000
const EXPORT_PAGE_SIZE = 1000

export interface OrganizationUsageExportInput {
  organizationId: string
  preset: UsageWindowPreset
  startDate?: Date
  endDate?: Date
  /** Viewer calendar, so a date-only custom bound means midnight there. */
  timezone?: string
  source?: InternalUsageLogSource[]
}

export interface OrganizationUsageExportRow {
  createdAt: string
  source: string
  description: string
  workflowName: string | null
  /**
   * Unrounded, unlike the event list's integer credits.
   *
   * A CSV is an analysis surface, and rounding each row to a whole credit printed a
   * real sub-credit charge as `0` — the charge disappearing rather than reading as
   * small. Full precision here also makes the column summable, which the previous
   * `"N credits"` label never was.
   */
  credits: number
}

export interface OrganizationUsageExportResult {
  rows: OrganizationUsageExportRow[]
  truncated: boolean
}

/**
 * Every event in the window, paged to the cap.
 *
 * Returns data, not CSV: serialization is presentation and belongs in the route, so
 * this module stays free of any HTTP concern.
 */
export const exportOrganizationUsageEvents = defineAuthorizedOrganizationUsageUseCase({
  operation: organizationUsageOperations.exportEvents,
  organizationId: (input: OrganizationUsageExportInput) => input.organizationId,
  async execute({ input, context }): Promise<OrganizationUsageExportResult> {
    const window = resolveUsageAnalyticsWindow({
      preset: input.preset,
      period: context.period,
      customStart: input.startDate,
      customEnd: input.endDate,
      timezone: input.timezone,
    })
    const ledgerFilter = usageWindowLedgerFilter(window)

    const rows: OrganizationUsageExportRow[] = []
    let cursor: string | undefined
    /**
     * The cursor row's timestamp, carried forward from the page that produced it.
     *
     * Without it `getUsageLogs` resolves the cursor with a lookup on the primary
     * before it can read the replica — once per page, up to a hundred times for a
     * capped export. This loop is the exact case that option was added for.
     */
    let cursorCreatedAt: Date | undefined
    let truncated = false

    while (rows.length < USAGE_EXPORT_SAFETY_CAP) {
      const page = await getBillingEntityUsageLogs(context.billingEntity, {
        // One derivation for both predicates, so the CSV covers exactly the rows the
        // summary and breakdowns aggregate over.
        ...ledgerFilter,
        ...(input.source?.length ? { source: input.source } : {}),
        limit: EXPORT_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
        ...(cursorCreatedAt ? { cursorCreatedAt } : {}),
        // Each page would otherwise repeat the same cursor-independent aggregate
        // for a total this export never reads.
        includeSummary: false,
      })

      for (const log of page.logs) {
        rows.push({
          createdAt: log.createdAt,
          source: log.source,
          description: log.description,
          workflowName: log.workflowName ?? null,
          credits: log.cost * CREDIT_MULTIPLIER,
        })
      }

      if (!page.pagination.hasMore || !page.pagination.nextCursor) break
      const cursorRow = page.logs.find((log) => log.id === page.pagination.nextCursor)
      cursor = page.pagination.nextCursor
      cursorCreatedAt = cursorRow ? new Date(cursorRow.createdAt) : undefined
      if (rows.length >= USAGE_EXPORT_SAFETY_CAP) {
        truncated = true
        break
      }
    }

    return { rows: rows.slice(0, USAGE_EXPORT_SAFETY_CAP), truncated }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORGANIZATION_USAGE_EXPORTED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    description: 'Exported organization usage events',
    metadata: {
      format: 'csv',
      dataset: 'usage_events',
      rowCount: result.rows.length,
      truncated: result.truncated,
    },
  }),
})
