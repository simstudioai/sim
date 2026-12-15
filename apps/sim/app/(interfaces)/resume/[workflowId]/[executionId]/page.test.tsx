import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ForbiddenOperationError,
  InsufficientWorkspacePermissionsError,
} from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  authorizeResume: vi.fn(),
  resumePage: vi.fn(() => null),
  unavailablePage: vi.fn(() => null),
}))

vi.mock('next/navigation', () => nextNavigationMock)

vi.mock('@/lib/workflows/application/read-paused-workflow-execution', () => ({
  readPausedWorkflowExecution: { authorize: mocks.authorize },
}))

vi.mock('@/lib/workflows/application/resume-run', () => ({
  resumeWorkflowRun: { authorize: mocks.authorizeResume },
}))

vi.mock('@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-page-client', () => ({
  default: mocks.resumePage,
}))

vi.mock(
  '@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-execution-unavailable',
  () => ({
    ResumeExecutionUnavailable: mocks.unavailablePage,
  })
)

import ResumeExecutionPageWrapper from '@/app/(interfaces)/resume/[workflowId]/[executionId]/page'

const mockGetSession = authMockFns.mockGetSession

const PAGE_PARAMS = { workflowId: 'workflow-1', executionId: 'execution-1' }

function pageProps(contextId?: string) {
  return {
    params: Promise.resolve(PAGE_PARAMS),
    searchParams: Promise.resolve(contextId ? { contextId } : {}),
  }
}

describe('ResumeExecutionPageWrapper', () => {
  beforeEach(() => {
    mockGetSession.mockResolvedValue({
      user: { id: 'user-1' },
      session: { id: 'session-1' },
    })
    mocks.authorize.mockResolvedValue(undefined)
    mocks.authorizeResume.mockResolvedValue(undefined)
  })

  it('redirects an unauthenticated visitor before any protected lookup', async () => {
    mockGetSession.mockResolvedValueOnce(null)
    const callbackPath = '/resume/workflow-1/execution-1?contextId=context-1'

    await expect(ResumeExecutionPageWrapper(pageProps('context-1'))).rejects.toThrow(
      `NEXT_REDIRECT:/login?callbackUrl=${encodeURIComponent(callbackPath)}`
    )
    expect(mocks.authorize).not.toHaveBeenCalled()
  })

  it('authorizes the session without serializing paused execution detail into the page', async () => {
    const result = await ResumeExecutionPageWrapper(pageProps('context-1'))

    expect(mocks.authorize).toHaveBeenCalledWith({
      principal: createSessionPrincipal(),
      input: PAGE_PARAMS,
    })
    expect(result.props).toMatchObject({
      params: PAGE_PARAMS,
      initialContextId: 'context-1',
      resumeRefusal: null,
    })
    expect(mocks.authorizeResume).toHaveBeenCalledWith({
      principal: createSessionPrincipal(),
      input: expect.objectContaining({ workflowId: 'workflow-1', runId: 'execution-1' }),
    })
    expect(result.type).toBe(mocks.resumePage)
    expect(result.key).toBe('workflow-1:execution-1:context-1')
    expect(result.props).not.toHaveProperty('initialExecutionDetail')
    expect(result.props).not.toHaveProperty('canLoadExecution')
  })

  it.each([
    {
      cause: 'a role below edit',
      refusal: new InsufficientWorkspacePermissionsError(),
      hint: 'You need edit access to resume this run.',
    },
    {
      cause: 'a retired workspace',
      refusal: new ForbiddenOperationError('WORKSPACE_RETIRED', 'This workspace is retired.'),
      hint: 'This workspace is retired.',
    },
    {
      cause: 'a run it cannot find',
      refusal: new OrchestrationError('not_found', 'Run not found'),
      hint: "You can't resume this run.",
    },
  ])(
    'gives a viewer who can read but not resume the run the page, saying why: $cause',
    async ({ refusal, hint }) => {
      mocks.authorizeResume.mockRejectedValueOnce(refusal)

      const result = await ResumeExecutionPageWrapper(pageProps('context-1'))

      expect(result.type).toBe(mocks.resumePage)
      expect(result.props).toMatchObject({ params: PAGE_PARAMS, resumeRefusal: hint })
    }
  )

  it.each([
    new OrchestrationError('forbidden', 'Insufficient workspace permissions'),
    new OrchestrationError('not_found', 'Workflow not found'),
  ])('renders a data-free concealed state after authorization refusal: %s', async (error) => {
    mocks.authorize.mockRejectedValueOnce(error)

    const result = await ResumeExecutionPageWrapper(pageProps())

    expect(result.type).toBe(mocks.unavailablePage)
    expect(result.type).not.toBe(mocks.resumePage)
    expect(result.props).toEqual({})
    expect(mocks.authorizeResume).not.toHaveBeenCalled()
  })
})
