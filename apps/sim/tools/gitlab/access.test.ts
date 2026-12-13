import { describe, expect, it } from 'vitest'
import { gitlabAddMemberTool } from '@/tools/gitlab/add_member'
import { gitlabInviteMemberTool } from '@/tools/gitlab/invite_member'
import { gitlabListMembersTool } from '@/tools/gitlab/list_members'
import { gitlabBlockUserTool } from '@/tools/gitlab/user_status_actions'

interface MockResponseOptions {
  ok?: boolean
  status?: number
  json?: unknown
  text?: string
  headers?: Record<string, string>
}

function mockResponse({
  ok = true,
  status = 200,
  json,
  text = '',
  headers = {},
}: MockResponseOptions): Response {
  return {
    ok,
    status,
    json: async () => json,
    text: async () => text,
    headers: {
      get: (key: string) => headers[key.toLowerCase()] ?? null,
    },
  } as unknown as Response
}

const baseArgs = { accessToken: 'pat', resourceType: 'group' as const, resourceId: '42' }

describe('gitlab_list_members', () => {
  it('defaults to /members/all so inherited members are included', () => {
    const url = gitlabListMembersTool.request.url({ ...baseArgs })
    expect(url).toBe('https://gitlab.com/api/v4/groups/42/members/all')
  })

  it('builds a project path and forwards pagination', () => {
    const url = gitlabListMembersTool.request.url({
      ...baseArgs,
      resourceType: 'project',
      resourceId: 'grp/proj',
      perPage: 50,
      page: 2,
    })
    expect(url).toBe('https://gitlab.com/api/v4/projects/grp%2Fproj/members/all?per_page=50&page=2')
  })
})

describe('gitlab_add_member', () => {
  it('treats a 409 as a soft success so workflows are re-runnable', async () => {
    const result = await gitlabAddMemberTool.transformResponse!(
      mockResponse({
        ok: false,
        status: 409,
        json: { message: 'Member already exists' },
        text: '{"message":"Member already exists"}',
      }),
      {} as never
    )
    expect(result.success).toBe(true)
    expect(result.output.alreadyMember).toBe(true)
  })

  it('surfaces a 409 that is not an already-member conflict as a failure', async () => {
    const result = await gitlabAddMemberTool.transformResponse!(
      mockResponse({ ok: false, status: 409, text: '{"message":"Seat limit reached"}' }),
      {} as never
    )
    expect(result.success).toBe(false)
  })
})

describe('gitlab_invite_member', () => {
  it('reports a per-email failure even when GitLab returns 200 with status:error', async () => {
    const result = await gitlabInviteMemberTool.transformResponse!(
      mockResponse({
        ok: true,
        status: 201,
        json: { status: 'error', message: { 'a@b.com': 'Already invited' } },
      }),
      {} as never
    )
    expect(result.success).toBe(false)
    expect(result.output.status).toBe('error')
  })
})

describe('gitlab_invite_member email normalization', () => {
  it('normalizes a comma-separated list with spaces into GitLab-accepted form', () => {
    const body = gitlabInviteMemberTool.request.body?.({
      ...baseArgs,
      email: 'alice@example.com, bob@example.com',
      accessLevel: 30,
    }) as Record<string, unknown>
    expect(body.email).toBe('alice@example.com,bob@example.com')
  })
})

describe('gitlab user status actions', () => {
  it('returns success with no user object when GitLab responds with a bare true', async () => {
    const result = await gitlabBlockUserTool.transformResponse!(
      mockResponse({ ok: true, status: 201, json: true }),
      {} as never
    )
    expect(result.success).toBe(true)
    expect(result.output.success).toBe(true)
    expect(result.output.user).toBeUndefined()
  })
})
