import { describe, expect, it } from 'vitest'
import { linearCreateCustomerRequestTool } from '@/tools/linear/create_customer_request'
import { linearListProjectsTool } from '@/tools/linear/list_projects'
import { linearUpdateCustomerRequestTool } from '@/tools/linear/update_customer_request'
import { linearUpdateNotificationTool } from '@/tools/linear/update_notification'
import { linearUpdateProjectTool } from '@/tools/linear/update_project'
import type { ToolConfig, ToolResponse } from '@/tools/types'

interface GraphqlBody {
  query: string
  variables: { input?: Record<string, unknown>; filter?: unknown }
}

function graphqlBody<P, R extends ToolResponse>(tool: ToolConfig<P, R>, params: P): GraphqlBody {
  const build = tool.request.body
  if (!build) throw new Error(`${tool.id} has no request body`)
  return build(params) as GraphqlBody
}

describe('Linear list projects team filter', () => {
  it('filters by team on the server so pagination matches the filtered set', () => {
    const body = graphqlBody(linearListProjectsTool, { teamId: ' team-1 ', accessToken: 'tok' })
    expect(body.variables.filter).toEqual({
      accessibleTeams: { some: { id: { eq: 'team-1' } } },
    })
  })
})

describe('Linear update project status', () => {
  it('sends statusId, never the removed state input', () => {
    const body = graphqlBody(linearUpdateProjectTool, {
      projectId: 'p1',
      statusId: 'ps1',
      state: 'started',
      accessToken: 'tok',
    })
    expect(body.variables.input).toEqual({ statusId: 'ps1' })
  })
})

describe('Linear customer requests', () => {
  it('never sends projectId, which the create input no longer accepts', () => {
    const body = graphqlBody(linearCreateCustomerRequestTool, {
      customerId: 'c1',
      issueId: 'ENG-1',
      projectId: 'p1',
      accessToken: 'tok',
    })
    expect(body.variables.input).not.toHaveProperty('projectId')
  })

  it('never sends projectId, which the update input does not accept', () => {
    const body = graphqlBody(linearUpdateCustomerRequestTool, {
      customerNeedId: 'n1',
      projectId: 'p1',
      accessToken: 'tok',
    })
    expect(body.variables.input).not.toHaveProperty('projectId')
  })
})

describe('Linear update notification', () => {
  it('marks a notification read now when readAt is blank', () => {
    const body = graphqlBody(linearUpdateNotificationTool, {
      notificationId: 'n1',
      readAt: '',
      accessToken: 'tok',
    })
    expect(typeof body.variables.input?.readAt).toBe('string')
    expect(body.variables.input?.readAt).not.toBe('')
  })
})
