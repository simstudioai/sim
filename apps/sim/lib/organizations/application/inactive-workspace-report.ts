import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { organization } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { defineOrganizationConfigurationUseCase } from '@/lib/organizations/application/authorized-configuration-use-case'
import { organizationOperations } from '@/lib/organizations/application/operations'
import { requireTeamOrganization } from '@/lib/organizations/team-only'

/** Whether the organization's owners and admins get the monthly inactive workspace report. */
export const readInactiveWorkspaceReport = defineOrganizationConfigurationUseCase({
  operation: organizationOperations.readInactiveWorkspaceReport,
  async execute({ input }: { input: { organizationId: string } }) {
    const [row] = await db
      .select({ enabled: organization.inactiveWorkspaceReportEnabled })
      .from(organization)
      .where(eq(organization.id, input.organizationId))
      .limit(1)
    if (!row) throw new OrchestrationError('not_found', 'Organization not found')
    return { enabled: row.enabled }
  },
})

/** Turns the monthly inactive workspace report on or off. It only ever reports; it changes nothing. */
export const setInactiveWorkspaceReport = defineOrganizationConfigurationUseCase({
  operation: organizationOperations.setInactiveWorkspaceReport,
  administratorError:
    'Forbidden - Only organization owners and admins can change the inactive workspace report',
  async execute({ input }: { input: { organizationId: string; enabled: boolean } }) {
    if (input.enabled)
      await requireTeamOrganization(input.organizationId, 'the inactive workspace report')
    const [updated] = await db
      .update(organization)
      .set({ inactiveWorkspaceReportEnabled: input.enabled, updatedAt: new Date() })
      .where(eq(organization.id, input.organizationId))
      .returning({ name: organization.name })
    if (!updated) throw new OrchestrationError('not_found', 'Organization not found')
    return { enabled: input.enabled, organizationName: updated.name }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORGANIZATION_UPDATED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    resourceName: result.organizationName,
    description: input.enabled
      ? 'Turned on the monthly inactive workspace report'
      : 'Turned off the monthly inactive workspace report',
    metadata: { inactiveWorkspaceReportEnabled: input.enabled },
  }),
})
