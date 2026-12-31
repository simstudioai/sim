import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { MAX_READ_CHARACTERS, MORE_COMMENTS_NOTE } from '@/lib/mothership/sources/content'
import {
  GLOBAL_TENANT,
  type SourceNode,
  type SourceProvider,
  type SourceRef,
  type SourceSession,
} from '@/lib/mothership/sources/types'

const PAGE_SIZE = 100
const MAX_COMMENT_PAGES = 10
const ITEM_PATH = /^\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)/
const ITEM_ID = /^([^/]+)\/([^/#]+)#(\d+)$/

/** GitHub numbers issues and pull requests together, and only their addresses tell them apart. */
function itemRef(address: unknown): (SourceRef & { parent: SourceRef }) | null {
  const href = toStringOrNull(address)
  if (!href || !URL.canParse(href)) return null
  const { hostname, pathname } = new URL(href)
  const match = hostname === 'github.com' ? pathname.match(ITEM_PATH) : null
  if (!match) return null
  const [, owner, repo, kind, number] = match
  const repository = `${owner}/${repo}`
  return {
    type: kind === 'pull' ? 'pull-request' : 'issue',
    externalId: `${repository}#${number}`,
    parent: { type: 'repository', externalId: repository },
  }
}

function itemNode(value: unknown): SourceNode | null {
  const item = toRecord(value)
  const ref = itemRef(item.html_url)
  const version = toStringOrNull(item.updated_at)
  if (!ref || !version) return null
  return {
    tenant: GLOBAL_TENANT,
    ...ref,
    name: `${toStringOrNull(item.title) ?? ref.externalId} (#${item.number})`,
    version,
    document: true,
  }
}

async function comments(session: SourceSession, toolId: string, params: Record<string, unknown>) {
  const lines: string[] = []
  let characters = 0
  for (let page = 1; ; page++) {
    const output = await session.call(toolId, {
      ...params,
      per_page: PAGE_SIZE,
      page,
    })
    const found = toArray(toRecord(output.metadata).comments).map(toRecord)
    /** One page past the last kept only tells whether there is more. */
    if (page > MAX_COMMENT_PAGES) return found.length ? [...lines, MORE_COMMENTS_NOTE] : lines
    for (const comment of found) {
      const body = toStringOrNull(comment.body)
      if (!body) continue
      lines.push(`${toStringOrNull(toRecord(comment.user).login) ?? 'Unknown'}: ${body}`)
      characters += body.length
    }
    if (found.length < PAGE_SIZE || characters >= MAX_READ_CHARACTERS) return lines
  }
}

const readItem = (_params: unknown, output: Record<string, unknown>) => itemNode(output.metadata)
/** The newer versions of the read tools answer with the issue or pull request itself. */
const readItemV2 = (_params: unknown, output: Record<string, unknown>) => itemNode(output)

export const githubSource: SourceProvider = {
  key: 'github',
  name: 'GitHub',
  credentialProviderId: 'github-repositories',
  storage: 'content',
  tools: [
    'github_list_my_repos',
    'github_list_issues',
    'github_get_issue',
    'github_list_issue_comments',
    'github_list_pr_comments',
  ],
  /** GitHub allows a person 5,000 requests an hour across everything they use. */
  budgets: [{ scope: 'account', name: 'rest', requestsPerMinute: 20 }],
  documents: ['issue', 'pull-request'],
  rereadMs: 28 * 24 * 60 * 60_000,

  async list(session, task) {
    const page = Number(task.cursor ?? 1)
    const output = await session.call('github_list_my_repos', {
      affiliation: 'owner,collaborator,organization_member',
      sort: 'full_name',
      per_page: PAGE_SIZE,
      page,
    })
    const repositories = toArray(output.items).map(toRecord)
    return {
      nodes: repositories.flatMap((repository) => {
        const fullName = toStringOrNull(repository.full_name)
        if (!fullName) return []
        const description = toStringOrNull(repository.description)
        return [
          {
            tenant: GLOBAL_TENANT,
            type: 'repository',
            externalId: fullName,
            name: fullName,
            meta: { ...(description && { description }) },
            version: toStringOrNull(repository.updated_at) ?? '0',
            document: false,
          },
        ]
      }),
      ...(repositories.length === PAGE_SIZE && {
        tasks: [{ cursor: String(page + 1) }],
      }),
    }
  },

  /** Newest first, so the listing ends at the first one last changed before `since`. */
  async discover(session, place, { since, cursor }) {
    const [owner, repo] = place.externalId.split('/')
    const page = Number(cursor ?? 1)
    const output = await session.call('github_list_issues', {
      owner,
      repo,
      state: 'all',
      sort: 'updated',
      direction: 'desc',
      per_page: PAGE_SIZE,
      page,
    })
    const listed = toArray(toRecord(output.metadata).issues).flatMap((item) => itemNode(item) ?? [])
    const changed = listed.filter((node) => Date.parse(node.version) >= since.getTime())
    const more = changed.length === listed.length && listed.length === PAGE_SIZE
    return { nodes: changed, cursor: more ? String(page + 1) : undefined }
  },

  async read(session, { externalId }) {
    const match = externalId.match(ITEM_ID)
    if (!match) return null
    const [, owner, repo, number] = match
    const target = { owner, repo }
    const output = await session.call('github_get_issue', {
      ...target,
      issue_number: Number(number),
    })
    const issue = toRecord(output.metadata)
    const node = itemNode(issue)
    if (!node) return null
    const discussion = await comments(session, 'github_list_issue_comments', {
      ...target,
      issue_number: Number(number),
    })
    const review =
      node.type === 'pull-request'
        ? await comments(session, 'github_list_pr_comments', {
            ...target,
            pullNumber: Number(number),
          })
        : []
    return {
      node,
      content: [
        `${node.name}\nState: ${toStringOrNull(issue.state) ?? 'unknown'}`,
        toStringOrNull(issue.body),
        ...discussion,
        ...review,
      ]
        .filter(Boolean)
        .join('\n\n'),
      url: toStringOrNull(issue.html_url) ?? undefined,
      activeAt: new Date(node.version),
    }
  },

  reads: {
    github_get_issue: readItem,
    github_get_issue_v2: readItemV2,
    github_pr: readItem,
    github_pr_v2: readItemV2,
  },
}
