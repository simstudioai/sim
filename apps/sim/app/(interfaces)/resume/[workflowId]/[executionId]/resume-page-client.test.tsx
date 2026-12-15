/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'
import type { PausePointWithQueue } from '@/hooks/queries/resume-execution'

const mocks = vi.hoisted(() => ({
  pauseContextDetail: vi.fn(),
  refetch: vi.fn(),
  resumeContext: vi.fn(),
  resumeExecutionDetail: vi.fn(),
}))

vi.mock('next/navigation', () => nextNavigationMock)

vi.mock('@/hooks/queries/resume-execution', () => ({
  resumeKeys: {
    execution: (workflowId: string, executionId: string) => [
      'resume-execution',
      'execution',
      workflowId,
      executionId,
    ],
    context: (workflowId: string, executionId: string, contextId: string) => [
      'resume-execution',
      'context',
      workflowId,
      executionId,
      contextId,
    ],
  },
  usePauseContextDetail: mocks.pauseContextDetail,
  useResumeContext: mocks.resumeContext,
  useResumeExecutionDetail: mocks.resumeExecutionDetail,
}))

import ResumeExecutionPage, {
  selectInitialResumeContextId,
} from '@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-page-client'

const params = { workflowId: 'workflow-1', executionId: 'execution-1' }

let container: HTMLDivElement
let queryClient: QueryClient
let root: Root

function apiError(status: number): ApiClientError {
  return new ApiClientError({
    status,
    message: status === 404 ? 'Workflow not found' : 'Request failed',
    body: { error: 'Request failed' },
  })
}

function renderPage(initialContextId?: string, resumeRefusal: string | null = null) {
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ResumeExecutionPage
          params={params}
          initialContextId={initialContextId}
          resumeRefusal={resumeRefusal}
        />
      </QueryClientProvider>
    )
  })
}

function pausePoint(overrides: Partial<PausePointWithQueue>): PausePointWithQueue {
  return {
    contextId: 'context-1',
    response: { data: {} },
    registeredAt: '2026-12-01T00:00:00.000Z',
    resumeStatus: 'paused',
    snapshotReady: true,
    ...overrides,
  }
}

function showPausePoint(point: PausePointWithQueue) {
  const execution = {
    id: 'paused-1',
    workflowId: params.workflowId,
    executionId: params.executionId,
    status: 'paused',
    totalPauseCount: 1,
    resumedCount: 0,
    pausedAt: point.registeredAt,
    updatedAt: point.registeredAt,
    expiresAt: null,
    metadata: null,
    triggerIds: [],
    pausePoints: [point],
  }
  mocks.resumeExecutionDetail.mockReturnValue({
    data: { ...execution, queue: [] },
    error: null,
    isError: false,
    isFetching: false,
    isLoading: false,
    refetch: mocks.refetch,
  })
  mocks.pauseContextDetail.mockReturnValue({
    data: { execution, pausePoint: point, queue: [] },
    isLoading: false,
  })
}

function resumeButton(): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find(
    (candidate) => candidate.textContent === 'Resume execution'
  )
  if (!button) throw new Error('Resume button is not rendered')
  return button
}

describe('ResumeExecutionPage', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mocks.pauseContextDetail.mockReturnValue({ data: undefined, isLoading: false })
    mocks.resumeContext.mockReturnValue({ mutateAsync: vi.fn() })
    mocks.resumeExecutionDetail.mockReturnValue({
      data: undefined,
      error: null,
      isError: false,
      isFetching: true,
      isLoading: true,
      refetch: mocks.refetch,
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    queryClient.clear()
    container.remove()
  })

  it('renders a concealed state for an absent or newly inaccessible execution', () => {
    mocks.resumeExecutionDetail.mockReturnValue({
      data: undefined,
      error: apiError(404),
      isError: true,
      isFetching: false,
      isLoading: false,
      refetch: mocks.refetch,
    })

    renderPage('context-1')

    expect(container.textContent).toContain('Execution not found')
    expect(container.textContent).not.toContain('Failed to load execution')
    expect(mocks.pauseContextDetail).toHaveBeenLastCalledWith(
      params.workflowId,
      params.executionId,
      undefined
    )
  })

  it.each([
    {
      title: 'offers Resume for a timed wait that is due',
      point: pausePoint({ pauseKind: 'time', isDue: true }),
      resumeRefusal: null,
      disabled: false,
    },
    {
      title: "never offers Resume for a wait that isn't due",
      point: pausePoint({ pauseKind: 'time', isDue: false }),
      resumeRefusal: null,
      disabled: true,
    },
    {
      title: "never offers Resume to a viewer who can't resume the run",
      point: pausePoint({ pauseKind: 'human' }),
      resumeRefusal: 'You need edit access to resume this run.',
      disabled: true,
    },
  ])('$title', ({ point, resumeRefusal, disabled }) => {
    showPausePoint(point)

    renderPage(point.contextId, resumeRefusal)

    expect(resumeButton().disabled).toBe(disabled)
  })
})

describe('selectInitialResumeContextId', () => {
  const pausePoints = [
    { contextId: 'resumed-context', resumeStatus: 'resumed' },
    { contextId: 'paused-context', resumeStatus: 'paused' },
  ] as PausePointWithQueue[]

  it('uses a requested context only when the authorized execution contains it', () => {
    expect(selectInitialResumeContextId(pausePoints, 'paused-context')).toBe('paused-context')
    expect(selectInitialResumeContextId(pausePoints, 'unknown-context')).toBe('paused-context')
  })

  it('opens an approval rather than a wait that is not due yet', () => {
    const points = [
      pausePoint({ contextId: 'wait', pauseKind: 'time', isDue: false }),
      pausePoint({ contextId: 'approval', pauseKind: 'human' }),
    ]

    expect(selectInitialResumeContextId(points)).toBe('approval')
  })
})
