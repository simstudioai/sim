import { oldestInstant } from '@/lib/sim-search/live/activity-page'
import { gitLabDocumentUrl } from '@/lib/sim-search/live/gitlab'
import { array, NativeSearchError, object, string } from '@/lib/sim-search/live/http'
import type {
  NativeActivityEvent,
  NativeActivityInput,
  NativeActivityPage,
  NativeClient,
} from '@/lib/sim-search/live/types'

/** Event pages one call reads to reach the window, bounding a person with heavy recent activity. */
const GITLAB_EVENT_PAGES = 3
/** Events per page; each surviving event costs its verification a request, within the budget. */
const GITLAB_EVENT_PAGE_SIZE = 15
/** Projects a member account looks up per call to link its events; later events wait a page. */
const GITLAB_ACTIVITY_PROJECT_LOOKUPS = 5

/** GitLab's action names, as the shared activity actions name what the person did. */
const GITLAB_ACTIONS: Record<string, NativeActivityEvent['action']> = {
  opened: 'created',
  created: 'created',
  pushed: 'committed',
  'pushed to': 'committed',
  'pushed new': 'committed',
  closed: 'edited',
  reopened: 'edited',
  updated: 'edited',
  merged: 'edited',
  accepted: 'edited',
  approved: 'involved',
  'commented on': 'commented',
}

/** One calendar day, as the events API takes its exclusive `after` and `before` bounds. */
const day = (time: number) => new Date(time).toISOString().slice(0, 10)
const DAY_MS = 86_400_000

/** Where one account's GitLab activity comes from and which of its projects it serves. */
interface GitLabActivitySource {
  /** The events listing: the token owner's own, or one person's for an administrator's token. */
  path: string
  /** The collections the source serves; events naming any other are left out. */
  kinds?: ReadonlySet<string>
  /**
   * The web URL of a project the source serves, `undefined` for a project it does not serve, or
   * `null` for one this call cannot look up: the call stops there and a later page resumes at it.
   */
  projectUrl(projectId: string): Promise<string | undefined | null>
}

/**
 * What one GitLab event did to a document, or null for events that name nothing activity reports:
 * an issue or merge request the person opened, changed, approved or commented on (internal and
 * system notes are left out), or the commit a branch push ended at.
 */
function activityEvent(row: Record<string, unknown>): NativeActivityEvent | null {
  const at = Date.parse(string(row.created_at))
  const action = GITLAB_ACTIONS[string(row.action_name)]
  if (!Number.isFinite(at) || !action) return null
  const target = string(row.target_type)
  const note = object(row.note)
  const push = object(row.push_data)
  let kind: string
  let id: string
  let title = string(row.target_title)
  let content = title
  if (target === 'Issue' || target === 'MergeRequest') {
    kind = target === 'Issue' ? 'issues' : 'merge_requests'
    id = string(row.target_iid)
  } else if (target === 'Note' || target === 'DiffNote' || target === 'DiscussionNote') {
    if (note.internal === true || note.confidential === true || note.system === true) return null
    const noteable = string(note.noteable_type)
    if (noteable !== 'Issue' && noteable !== 'MergeRequest') return null
    kind = noteable === 'Issue' ? 'issues' : 'merge_requests'
    id = string(note.noteable_iid)
    /**
     * A diff comment's file may sit outside a source's code scope, which a read of the merge
     * request hides; activity names the comment without its text.
     */
    if (target !== 'DiffNote') content = string(note.body)
  } else if (push.commit_to && push.ref_type === 'branch') {
    kind = 'commits'
    id = string(push.commit_to)
    title = string(push.commit_title) || id.slice(0, 8)
    content = title
  } else return null
  if (!id) return null
  return {
    document: {
      id,
      container: string(row.project_id),
      kind,
      /** Each event is its own entry, though several name the same issue or merge request. */
      dedupeKey: `event:${string(row.id)}`,
      title: title || `${kind === 'issues' ? 'Issue #' : '!'}${id}`,
      url: '',
      content,
      modifiedAt: new Date(at).toISOString(),
    },
    at: new Date(at).toISOString(),
    action,
    collaborators: [],
  }
}

/**
 * The person's own GitLab contributions, newest first by when they acted: one stream read from
 * GitLab's events, at most a few pages a call. Events newer than the bound are read past; a call
 * that reads only those reports where it stopped, past the bound, so the listing stops this
 * account instead of reading the same events again. A call that stops at an event whose project
 * it cannot look up yet reports that event's instant, so the next page reads it again.
 */
export async function gitLabActivity(
  client: NativeClient,
  input: NativeActivityInput,
  source: GitLabActivitySource
): Promise<NativeActivityPage> {
  const start = Date.parse(input.start)
  const end = Date.parse(input.end)
  const pageSize = Math.min(GITLAB_EVENT_PAGE_SIZE, Math.max(1, input.limit))
  const events: NativeActivityEvent[] = []
  const read: string[] = []
  let more = false
  let reachedBound = false
  let stoppedAt: string | undefined
  for (let page = 1; page <= GITLAB_EVENT_PAGES && !reachedBound; page++) {
    const response = await client.json(source.path, {
      query: {
        after: day(start - DAY_MS),
        before: day(end + DAY_MS),
        sort: 'desc',
        per_page: String(pageSize),
        page: String(page),
      },
      signal: input.signal,
    })
    if (!Array.isArray(response) || response.length > pageSize)
      throw new NativeSearchError('unavailable', 'GitLab returned an invalid event listing.')
    const rows = array(response)
    more = rows.length === pageSize
    for (const row of rows) {
      const at = Date.parse(string(row.created_at))
      if (!Number.isFinite(at)) continue
      read.push(string(row.created_at))
      if (at > end) continue
      reachedBound = true
      if (at < start) {
        more = false
        break
      }
      const event = activityEvent(row)
      if (!event || (source.kinds && !source.kinds.has(event.document.kind ?? ''))) continue
      const projectUrl = await source.projectUrl(event.document.container ?? '')
      if (projectUrl === null) {
        stoppedAt = event.at
        break
      }
      if (!projectUrl) continue
      event.document.url = gitLabDocumentUrl(projectUrl, event.document.kind, event.document.id)
      events.push(event)
    }
    if (stoppedAt) return { streams: [{ events, more: true, scannedTo: stoppedAt }] }
    if (!more) break
  }
  const scannedTo = oldestInstant(read)
  return {
    streams: [{ events, more: more && Boolean(scannedTo), ...(scannedTo ? { scannedTo } : {}) }],
  }
}

/**
 * The connected member's own GitLab activity, from their user's events: the token owner's own
 * listing (`/events`) leaves out merge requests. Each event's project is looked up once for its
 * link, at most {@link GITLAB_ACTIVITY_PROJECT_LOOKUPS} projects a call.
 */
export async function gitLabMemberActivity(
  client: NativeClient,
  input: NativeActivityInput
): Promise<NativeActivityPage> {
  const user = string(
    object(await client.json('/api/v4/user', { memo: true, signal: input.signal })).id
  )
  if (!/^\d+$/.test(user))
    throw new NativeSearchError('unavailable', 'GitLab did not identify the connected user.')
  const lookups = new Map<string, Promise<string | undefined>>()
  return gitLabActivity(client, input, {
    path: `/api/v4/users/${user}/events`,
    async projectUrl(projectId) {
      if (!/^\d+$/.test(projectId)) return undefined
      let lookup = lookups.get(projectId)
      if (!lookup) {
        if (lookups.size >= GITLAB_ACTIVITY_PROJECT_LOOKUPS) return null
        lookup = client
          .json(`/api/v4/projects/${projectId}`, { memo: true, signal: input.signal })
          .then(
            (project) => string(object(project).web_url) || undefined,
            /** A project deleted since, or no longer visible to the member, links nothing. */
            (error: unknown) => {
              if (error instanceof NativeSearchError && error.httpStatus === 404) return undefined
              throw error
            }
          )
        lookups.set(projectId, lookup)
      }
      return lookup
    },
  })
}
