import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import {
  atlassianBudgets,
  siteCalls,
  siteListings,
} from '@/lib/mothership/sources/providers/atlassian'
import { versionOf } from '@/lib/mothership/sources/providers/version'
import type { SourceProvider } from '@/lib/mothership/sources/types'

const PAGE_SIZE = 50

/**
 * Jira keeps its places only: the projects each account can browse, with their names. Its issues are
 * read when someone asks, never kept here, since a project can let each issue be seen by its
 * reporter, assignee or a user field alone, which no project-wide access can say.
 */
export const jiraSource: SourceProvider = {
  key: 'jira',
  name: 'Jira',
  credentialProviderId: 'jira',
  storage: 'topology',
  tools: ['jira_list_projects'],
  budgets: atlassianBudgets('jira'),

  async list(session, task) {
    if (!task.tenant) return siteListings(session, 'Jira')
    const { tenant } = task
    const startAt = Number(task.cursor ?? 0)
    const output = await (
      await siteCalls(session, 'Jira', tenant)
    )('jira_list_projects', {
      /** An administrator is shown projects whose issues they cannot open. */
      action: 'browse',
      startAt,
      maxResults: PAGE_SIZE,
    })
    const projects = toArray(output.projects).map(toRecord)
    return {
      nodes: projects.flatMap((project) => {
        const id = toStringOrNull(project.id)
        const name = toStringOrNull(project.name)
        if (!id || !name) return []
        const key = toStringOrNull(project.key)
        return [
          {
            tenant,
            type: 'project',
            externalId: id,
            name,
            meta: { ...(key && { key }) },
            version: versionOf(key, name),
            document: false,
          },
        ]
      }),
      ...(output.isLast === false &&
        projects.length > 0 && {
          tasks: [{ tenant, cursor: String(startAt + projects.length) }],
        }),
    }
  },
}
