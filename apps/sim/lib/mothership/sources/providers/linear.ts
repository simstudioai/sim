import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { MAX_READ_CHARACTERS, MORE_COMMENTS_NOTE } from '@/lib/mothership/sources/content'
import { versionOf } from '@/lib/mothership/sources/providers/version'
import {
  GLOBAL_TENANT,
  SourceCallError,
  type SourceNode,
  type SourceProvider,
  type SourceToolRead,
} from '@/lib/mothership/sources/types'

const PAGE_SIZE = 100
const MAX_COMMENTS = 1000
/** Pages of comments read at most, however many of them have no text. */
const MAX_COMMENT_PAGES = 20
const teamRef = (externalId: string) => ({ type: 'team', externalId })

/** The workspace a Linear address is in, the first part of its path. */
export const linearWorkspaceOf = (url: string | null | undefined) =>
  url && URL.canParse(url) ? new URL(url).pathname.split('/')[1]?.toLowerCase() : undefined

/** Issues go by their permanent id: an identifier changes when its issue moves to another team. */
function issueNode(value: unknown, teamId?: string): SourceNode | null {
  const issue = toRecord(value)
  const id = toStringOrNull(issue.id)
  const team = toStringOrNull(issue.teamId) ?? teamId
  const version = toStringOrNull(issue.updatedAt)
  if (!id || !team || !version) return null
  const key = toStringOrNull(issue.identifier)
  const workspace = linearWorkspaceOf(toStringOrNull(issue.url))
  return {
    tenant: GLOBAL_TENANT,
    type: 'issue',
    externalId: id,
    parent: teamRef(team),
    name: [key, toStringOrNull(issue.title)].filter(Boolean).join(' '),
    /** The key a link names it by, which repeats across workspaces, so with its workspace. */
    ...(key && workspace && { meta: { key, workspace } }),
    version,
    document: true,
  }
}

const nextPage = (value: unknown) => {
  const page = toRecord(value)
  return page.hasNextPage === true ? (toStringOrNull(page.endCursor) ?? undefined) : undefined
}

export const linearSource: SourceProvider = {
  key: 'linear',
  name: 'Linear',
  credentialProviderId: 'linear',
  storage: 'content',
  tools: ['linear_list_teams', 'linear_read_issues', 'linear_get_issue', 'linear_list_comments'],
  /** Linear allows an app 5,000 requests an hour for each person. */
  budgets: [{ scope: 'account', name: 'graphql', requestsPerMinute: 20 }],
  documents: ['issue'],
  goneMessage: /^Entity not found/,
  rereadMs: 28 * 24 * 60 * 60_000,

  async list(session, task) {
    const output = await session.call('linear_list_teams', {
      first: PAGE_SIZE,
      after: task.cursor,
    })
    const cursor = nextPage(output.pageInfo)
    return {
      nodes: toArray(output.teams).flatMap((value) => {
        const team = toRecord(value)
        const id = toStringOrNull(team.id)
        const name = toStringOrNull(team.name)
        if (!id || !name) return []
        const key = toStringOrNull(team.key)
        const description = toStringOrNull(team.description)
        return [
          {
            tenant: GLOBAL_TENANT,
            ...teamRef(id),
            name,
            meta: { ...(key && { key }), ...(description && { description }) },
            version: versionOf(key, name, description),
            document: false,
          },
        ]
      }),
      ...(cursor && { tasks: [{ cursor }] }),
    }
  },

  async discover(session, place, { since, cursor }) {
    const output = await session.call('linear_read_issues', {
      teamId: place.externalId,
      updatedAfter: since.toISOString(),
      first: PAGE_SIZE,
      after: cursor,
    })
    return {
      nodes: toArray(output.issues).flatMap((issue) => issueNode(issue, place.externalId) ?? []),
      cursor: nextPage(output),
    }
  },

  async read(session, { externalId }) {
    const output = await session.call('linear_get_issue', {
      issueId: externalId,
    })
    const issue = toRecord(output.issue)
    /** Linear keeps a deleted issue in its trash for a while, where it may still be read by id. */
    if (issue.trashed === true) throw new SourceCallError('gone', 'The issue is in the trash')
    const node = issueNode(issue)
    if (!node) return null
    const comments: string[] = []
    let after: string | undefined
    let characters = 0
    let pages = 0
    do {
      const page = await session.call('linear_list_comments', {
        issueId: node.externalId,
        first: PAGE_SIZE,
        after,
      })
      for (const value of toArray(page.comments)) {
        const comment = toRecord(value)
        const body = toStringOrNull(comment.body)
        if (body) {
          comments.push(`${toStringOrNull(toRecord(comment.user).name) ?? 'Unknown'}: ${body}`)
          characters += body.length
        }
      }
      after = nextPage(page.pageInfo)
      pages++
    } while (
      after &&
      comments.length < MAX_COMMENTS &&
      pages < MAX_COMMENT_PAGES &&
      characters < MAX_READ_CHARACTERS
    )
    if (after) comments.push(MORE_COMMENTS_NOTE)
    const status = toStringOrNull(toRecord(issue.state).name)
    const assignee = toStringOrNull(toRecord(issue.assignee).name)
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
      url: toStringOrNull(issue.url) ?? undefined,
      activeAt: new Date(node.version),
    }
  },

  reads: {
    linear_get_issue: (_params, output): SourceToolRead | null => issueNode(output.issue),
  },
}
