import type { FakeProviders, FakeRequest } from '@/lib/mothership/sources/fixtures.test-helpers'

const DAY_MS = 24 * 60 * 60_000

interface Team {
  id: string
  name: string
  description?: string
  /** The tokens of those in the team; a team without any is everyone's. */
  members?: string[]
}

export interface FakeIssue {
  id: string
  identifier: string
  title: string
  description?: string
  team: string
  updatedAt: string
  comments: Array<{ author: string; body: string }>
  /** The connections a private team shares this one issue with, outside the team. */
  sharedWith?: string[]
  /** Deleted, and in Linear's trash, which lists it nowhere but answers for it by id. */
  trashed?: boolean
}

/** A Linear workspace that shows each person what Linear would: their teams, and those teams' issues. */
export class FakeLinear {
  teams: Team[] = []
  issues: FakeIssue[] = []
  /** Answers a call with this instead, or runs first when it answers nothing. */
  refuse?: (request: FakeRequest) => Response | undefined | Promise<Response | undefined>
  /** Whose connection read an issue, once for each read. */
  readsBy: string[] = []

  constructor(providers: FakeProviders) {
    providers.on(
      'api.linear.app',
      async (request) => (await this.refuse?.(request)) ?? this.answer(request)
    )
  }

  addTeam(team: Team): Team {
    this.teams.push(team)
    return team
  }

  /** An issue last changed three days ago, unless it says otherwise. */
  addIssue(issue: Pick<FakeIssue, 'title' | 'team'> & Partial<FakeIssue>): FakeIssue {
    const number = this.issues.length + 1
    const added = {
      id: `a0000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
      /** Linear keys an issue by its team's key, as the team listing gives it. */
      identifier: `${issue.team.toUpperCase()}-${number}`,
      updatedAt: new Date(Date.now() - 3 * DAY_MS).toISOString(),
      comments: [],
      ...issue,
    }
    this.issues.push(added)
    return added
  }

  /** Changes an issue, which moves its last change to now. */
  change(issue: FakeIssue, changes: Partial<FakeIssue> = {}): void {
    Object.assign(issue, changes, { updatedAt: new Date().toISOString() })
  }

  private answer({ body, token }: FakeRequest): unknown {
    const query = String(body.query)
    const sent = JSON.stringify(body.variables ?? {})
    const teams = this.teams.filter(({ members }) => !members || members.includes(token))
    const visible = this.issues.filter(
      (issue) =>
        teams.some(({ id }) => id === issue.team) || issue.sharedWith?.includes(token) === true
    )
    /** Linear takes an issue's key where it takes its id. */
    const named = visible.find(
      ({ id, identifier }) => sent.includes(`"${id}"`) || sent.includes(`"${identifier}"`)
    )
    const last = { hasNextPage: false, endCursor: null }
    const missing = { errors: [{ message: 'Entity not found: Issue' }] }
    if (/comments\s*\(/.test(query))
      return named
        ? {
            data: {
              issue: {
                comments: {
                  nodes: named.comments.map(({ author, body }, n) => ({
                    id: `c${n}`,
                    body,
                    user: { id: author, name: author },
                  })),
                  pageInfo: last,
                },
              },
            },
          }
        : missing
    if (/issue\s*\(\s*id/.test(query)) {
      if (!named) return missing
      this.readsBy.push(token)
      return {
        data: {
          issue: {
            ...this.shown(named),
            /** Only what was asked for. */
            ...(/\btrashed\b/.test(query) && { trashed: named.trashed === true }),
          },
        },
      }
    }
    if (/issues\s*\(/.test(query))
      return {
        data: {
          issues: {
            nodes: visible
              .filter(({ team, trashed }) => sent.includes(`"${team}"`) && !trashed)
              .map((issue) => this.shown(issue)),
            pageInfo: last,
          },
        },
      }
    return {
      data: {
        teams: {
          nodes: teams.map(({ id, name, description }) => ({
            id,
            name,
            key: id.toUpperCase(),
            ...(description && { description }),
          })),
          pageInfo: last,
        },
      },
    }
  }

  private shown({ id, identifier, title, description, team, updatedAt }: FakeIssue) {
    return {
      id,
      identifier,
      title,
      description: description ?? '',
      url: `https://linear.app/acme/issue/${identifier}`,
      updatedAt,
      state: { id: 's', name: 'Todo', type: 'unstarted' },
      team: { id: team, name: this.teams.find((candidate) => candidate.id === team)?.name ?? team },
      labels: { nodes: [] },
    }
  }
}
