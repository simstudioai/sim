import { AuditAction, AuditResourceType } from '@sim/audit'
import type { PeopleSyncConfig, PeopleSyncIssueFilters } from '@/lib/api/contracts/people-sync'
import type { CursorKey } from '@/lib/api/list-query'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { formatCsvValue, toCsvRow } from '@/lib/core/utils/csv'
import { requirePeopleEnabled } from '@/lib/people/feature-flag'
import { adminConsoleUrl, describeIssue, ISSUE_CATEGORY_LABELS } from '@/lib/people/sync/issue-text'
import {
  configureDirectorySync,
  disconnectDirectorySync,
  getDirectorySync,
  listDirectorySyncIssues,
  readDirectorySyncIssues,
  requestDirectorySync,
} from '@/lib/people/sync/service'

interface OrganizationInput {
  organizationId: string
}

const admin = { minimumRole: 'admin', principalKinds: ['session'] } as const
function authorizePeople<I extends OrganizationInput>({ input }: OrganizationUseCaseContext<I>) {
  return requirePeopleEnabled(input.organizationId)
}

export const getPeopleSync = defineAuthorizedOrganizationUseCase({
  // permission-group-exempt: administrators manage directory sources independently of member-directory visibility.
  operation: defineOrganizationOperation({
    id: 'organization.people.sync.get',
    capability: 'none',
    ...admin,
  }),
  authorizeResource: authorizePeople,
  async execute({ input }: OrganizationUseCaseContext<OrganizationInput>) {
    return { sync: await getDirectorySync(input.organizationId) }
  },
})

/** The accounts the last publish skipped, kept or changed, for administrators to correct at the source. */
export const listPeopleSyncIssues = defineAuthorizedOrganizationUseCase({
  // permission-group-exempt: administrators manage directory sources independently of member-directory visibility.
  operation: defineOrganizationOperation({
    id: 'organization.people.sync.issues.list',
    capability: 'none',
    ...admin,
  }),
  authorizeResource: authorizePeople,
  async execute({
    input,
  }: OrganizationUseCaseContext<
    OrganizationInput & PeopleSyncIssueFilters & { cursorKeys?: CursorKey[] }
  >) {
    return listDirectorySyncIssues(
      input.organizationId,
      { category: input.category, search: input.search },
      input.cursorKeys
    )
  },
})

const ISSUE_CSV_HEADER = toCsvRow([
  'Category',
  'Name',
  'Username',
  'Email',
  'Title',
  'Problem',
  'What Sim did',
  'Since',
  'Source ID',
  'Admin console',
])

type ExportIssuesInput = OrganizationInput &
  Partial<Pick<PeopleSyncIssueFilters, 'category'>> &
  Pick<PeopleSyncIssueFilters, 'search'>

/** Every issue as CSV, so administrators can work through them at the source. */
export const exportPeopleSyncIssues = defineAuthorizedOrganizationUseCase({
  // permission-group-exempt: administrators manage directory sources independently of member-directory visibility.
  operation: defineOrganizationOperation({
    id: 'organization.people.sync.issues.export',
    capability: 'none',
    ...admin,
  }),
  authorizeResource: authorizePeople,
  async execute({ input }: OrganizationUseCaseContext<ExportIssuesInput>) {
    const { source, issues, truncated } = await readDirectorySyncIssues(input.organizationId, {
      category: input.category,
      search: input.search,
    })
    const lines = [ISSUE_CSV_HEADER]
    for (const issue of issues) {
      const { problem, outcome } = source
        ? describeIssue(issue, issue.category, source.source)
        : { problem: '', outcome: '' }
      lines.push(
        toCsvRow(
          [
            ISSUE_CATEGORY_LABELS[issue.category],
            issue.name,
            issue.login,
            issue.email,
            issue.title,
            problem,
            outcome,
            issue.since,
            issue.externalId,
            source ? adminConsoleUrl(source.source, source.sourceTarget, issue.externalId) : null,
          ].map((value) => formatCsvValue(value))
        )
      )
    }
    return { csv: `${lines.join('\n')}\n`, rowCount: issues.length, truncated }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORG_PEOPLE_SYNC_ISSUES_EXPORTED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    description: 'Exported people directory sync issues',
    metadata: {
      format: 'csv',
      category: input.category ?? 'all',
      searched: Boolean(input.search?.trim()),
      rowCount: result.rowCount,
      truncated: result.truncated,
    },
  }),
})

export const configurePeopleSync = defineAuthorizedOrganizationUseCase({
  // permission-group-exempt: administrators manage directory sources independently of member-directory visibility.
  operation: defineOrganizationOperation({
    id: 'organization.people.sync.configure',
    capability: 'none',
    ...admin,
  }),
  authorizeResource: authorizePeople,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<OrganizationInput & { config: PeopleSyncConfig }>) {
    return {
      sync: await configureDirectorySync(input.organizationId, input.config, context.userId),
    }
  },
  projectAudit: ({ input }) => ({
    action: AuditAction.ORG_PEOPLE_SYNC_CONFIGURED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    description: 'Configured people directory sync',
    metadata: { source: input.config.source },
  }),
})

export const runPeopleSync = defineAuthorizedOrganizationUseCase({
  // permission-group-exempt: administrators manage directory sources independently of member-directory visibility.
  operation: defineOrganizationOperation({
    id: 'organization.people.sync.run',
    capability: 'none',
    ...admin,
  }),
  authorizeResource: authorizePeople,
  async execute({ input }: OrganizationUseCaseContext<OrganizationInput>) {
    return { sync: await requestDirectorySync(input.organizationId) }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORG_PEOPLE_SYNC_REQUESTED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    description: 'Requested people directory sync',
    metadata: { source: result.sync.source },
  }),
})

export const disconnectPeopleSync = defineAuthorizedOrganizationUseCase({
  // permission-group-exempt: administrators manage directory sources independently of member-directory visibility.
  operation: defineOrganizationOperation({
    id: 'organization.people.sync.disconnect',
    capability: 'none',
    ...admin,
  }),
  authorizeResource: authorizePeople,
  async execute({ input }: OrganizationUseCaseContext<OrganizationInput>) {
    await disconnectDirectorySync(input.organizationId)
    return { sync: null }
  },
  projectAudit: ({ input }) => ({
    action: AuditAction.ORG_PEOPLE_SYNC_DISCONNECTED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    description: 'Disconnected people directory sync',
  }),
})
