import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { MAX_READ_CHARACTERS } from '@/lib/mothership/sources/content'
import {
  atlassianBudgets,
  reachesSite,
  readSite,
  siteCalls,
  siteListings,
} from '@/lib/mothership/sources/providers/atlassian'
import { versionOf } from '@/lib/mothership/sources/providers/version'
import type { SourceNode, SourceProvider } from '@/lib/mothership/sources/types'

const PAGE_SIZE = 50
const MAX_COMMENTS = 1000
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/
const projectRef = (externalId: string) => ({ type: 'project', externalId })

/**
 * Someone who can open a project can still be kept from an issue with a security level, so the
 * project's access says nothing about such an issue and it is never read.
 */
const UNRESTRICTED = 'level is EMPTY'

function issueNode(tenant: string, value: unknown): SourceNode | null {
  const issue = toRecord(value)
  const key = toStringOrNull(issue.key)
  const projectId = toStringOrNull(toRecord(issue.project).id)
  const version = toStringOrNull(issue.updated)
  if (!key || !projectId || !version) return null
  return {
    tenant,
    type: 'issue',
    externalId: key,
    parent: projectRef(projectId),
    name: [key, toStringOrNull(issue.summary)].filter(Boolean).join(' '),
    version,
    document: true,
  }
}

export const jiraSource: SourceProvider = {
  key: 'jira',
  name: 'Jira',
  credentialProviderId: 'jira',
  storage: 'content',
  tools: ['jira_list_projects', 'jira_search_issues', 'jira_get_comments'],
  budgets: atlassianBudgets('jira'),
  ownsTenant: reachesSite('Jira'),
  documents: ['issue'],
  /** Issues are restricted one by one, so this is sooner than elsewhere. */
  rereadMs: 7 * 24 * 60 * 60_000,
  relativeWindow: true,
  /** Searching for one issue by key that is deleted, or hidden from the caller, is refused with this. */
  goneMessage: /does not exist for field 'issuekey'|for field 'issuekey' is invalid/i,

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
            ...projectRef(id),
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

  /**
   * Restricted issues are listed too: one that was read before its restriction is read again for it,
   * and so dropped. Jira reads dates in the account's time zone, so the time is given as minutes ago,
   * counted from the listing's start: a page token holds only for the query it came with, so every
   * page asks the same.
   */
  async discover(session, place, { since, startedAt, cursor }) {
    const minutes = Math.ceil((startedAt.getTime() - since.getTime()) / 60_000) + 1
    const output = await (
      await siteCalls(session, 'Jira', place.tenant)
    )('jira_search_issues', {
      jql: `project = ${place.externalId} AND updated >= "-${minutes}m" ORDER BY updated DESC`,
      fields: ['summary', 'updated', 'project'],
      maxResults: PAGE_SIZE,
      nextPageToken: cursor,
    })
    return {
      nodes: toArray(output.issues).flatMap((issue) => issueNode(place.tenant, issue) ?? []),
      cursor: toStringOrNull(output.nextPageToken) ?? undefined,
    }
  },

  async read(session, { tenant, externalId }) {
    if (!ISSUE_KEY.test(externalId)) return null
    const call = await siteCalls(session, 'Jira', tenant)
    const output = await call('jira_search_issues', {
      jql: `issuekey = "${externalId}" AND ${UNRESTRICTED}`,
      fields: ['summary', 'description', 'status', 'assignee', 'updated', 'project'],
      maxResults: 1,
    })
    const issue = toRecord(toArray(output.issues)[0])
    const node = issueNode(tenant, issue)
    if (!node) return null
    const comments: string[] = []
    let characters = 0
    for (let startAt = 0; startAt < MAX_COMMENTS && characters < MAX_READ_CHARACTERS;) {
      const page = await call('jira_get_comments', {
        issueKey: node.externalId,
        startAt,
        maxResults: PAGE_SIZE,
      })
      const found = toArray(page.comments).map(toRecord)
      for (const comment of found) {
        const body = toStringOrNull(comment.body)
        /** A comment shown to one role or group is hidden from others who can open the issue. */
        if (body && !comment.visibility) {
          comments.push(`${toStringOrNull(comment.authorName) ?? 'Unknown'}: ${body}`)
          characters += body.length
        }
      }
      startAt += found.length
      if (found.length === 0 || startAt >= Number(page.total ?? 0)) break
    }
    const status = toStringOrNull(toRecord(issue.status).name)
    const assignee = toStringOrNull(toRecord(issue.assignee).displayName)
    return {
      node,
      content: [
        [node.name, status && `Status: ${status}`, assignee && `Assignee: ${assignee}`]
          .filter(Boolean)
          .join('\n'),
        toStringOrNull(issue.description),
        ...comments,
      ]
        .filter(Boolean)
        .join('\n\n'),
      url: `https://${tenant}/browse/${node.externalId}`,
      activeAt: new Date(node.version),
    }
  },

  reads: {
    jira_retrieve: (params, output) => {
      const host = readSite(params)
      return host ? issueNode(host, output) : null
    },
  },
}
