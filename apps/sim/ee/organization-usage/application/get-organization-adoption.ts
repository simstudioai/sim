import { AuditAction, AuditResourceType } from '@sim/audit'
import type {
  AdoptionBreakdownDimension,
  AdoptionMemberSort,
} from '@/lib/api/contracts/organization-adoption'
import {
  ADOPTION_EXPORT_MAX_ROWS,
  adoptionDays,
  readAdoptionBreakdown,
  readAdoptionMemberPage,
  readAdoptionMembers,
  readAdoptionSummary,
} from '@/lib/billing/core/organization-adoption'
import { resolveUsageAnalyticsWindow, usageWindowBounds } from '@/lib/billing/core/usage-analytics'
import { readAdoptionByMember } from '@/lib/glean/import/adoption'
import {
  type AuthorizedOrganizationUsageContext,
  defineAuthorizedOrganizationUsageUseCase,
} from '@/ee/organization-usage/application/authorized-organization-usage-use-case'
import type { OrganizationUsageSummaryInput } from '@/ee/organization-usage/application/get-organization-usage-summary'
import { organizationUsageOperations } from '@/ee/organization-usage/application/operations'

type AdoptionWindowInput = Omit<OrganizationUsageSummaryInput, 'workspaceId'>

function resolveAdoptionDays(
  input: AdoptionWindowInput,
  context: AuthorizedOrganizationUsageContext
) {
  const window = resolveUsageAnalyticsWindow({
    preset: input.preset,
    period: context.period,
    customStart: input.startDate,
    customEnd: input.endDate,
    timezone: input.timezone,
  })
  return adoptionDays(context.organizationId, usageWindowBounds(window))
}

export const getOrganizationAdoptionSummary = defineAuthorizedOrganizationUsageUseCase({
  operation: organizationUsageOperations.readAdoption,
  organizationId: (input: AdoptionWindowInput) => input.organizationId,
  execute: ({ input, context }) => readAdoptionSummary(resolveAdoptionDays(input, context)),
})

export const listOrganizationAdoptionMembers = defineAuthorizedOrganizationUsageUseCase({
  operation: organizationUsageOperations.readAdoption,
  organizationId: (input: AdoptionWindowInput & { sort: AdoptionMemberSort; page: number }) =>
    input.organizationId,
  execute: ({ input, context }) =>
    readAdoptionMemberPage(resolveAdoptionDays(input, context), input.sort, input.page),
})

export const getOrganizationAdoptionBreakdown = defineAuthorizedOrganizationUsageUseCase({
  operation: organizationUsageOperations.readAdoption,
  organizationId: (input: AdoptionWindowInput & { dimension: AdoptionBreakdownDimension }) =>
    input.organizationId,
  execute: ({ input, context }) =>
    readAdoptionBreakdown(resolveAdoptionDays(input, context), input.dimension),
})

/** Every member, most active first, up to {@link ADOPTION_EXPORT_MAX_ROWS}. */
export const exportOrganizationAdoption = defineAuthorizedOrganizationUsageUseCase({
  operation: organizationUsageOperations.exportAdoption,
  organizationId: (input: AdoptionWindowInput) => input.organizationId,
  async execute({ input, context }) {
    const rows = await readAdoptionMembers(resolveAdoptionDays(input, context), 'days', {
      limit: ADOPTION_EXPORT_MAX_ROWS + 1,
      offset: 0,
    })
    const exported = rows.slice(0, ADOPTION_EXPORT_MAX_ROWS)
    return {
      rows: exported,
      gleanImports: await readAdoptionByMember(
        context.organizationId,
        exported.map(({ userId }) => userId)
      ),
      truncated: rows.length > ADOPTION_EXPORT_MAX_ROWS,
    }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORGANIZATION_USAGE_EXPORTED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    description: 'Exported member activity',
    metadata: {
      format: 'csv',
      dataset: 'member_adoption',
      rowCount: result.rows.length,
      truncated: result.truncated,
    },
  }),
})
