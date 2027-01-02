/** @vitest-environment jsdom */
import { act } from 'react'
import { toast } from '@sim/emcn'
import { flushMacrotask } from '@sim/testing'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import { AccessRequestReview } from '@/components/access-requests/access-request-review'
import {
  previewAccessRequestContract,
  resolveAccessRequestContract,
} from '@/lib/api/contracts/access-requests'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

const REQUEST = {
  id: 'req-1',
  organizationId: 'org-1',
  workspaceId: null,
  targetLabel: 'Slack',
  reason: 'Need it',
  status: 'pending',
  decisionReason: null,
  createdAt: '2027-01-01T00:00:00.000Z',
  decidedAt: null,
  groupName: 'Basic',
  requester: { id: 'user-1', name: 'Ada', email: 'ada@example.com' },
  requesters: [
    {
      requestId: 'req-1',
      id: 'user-1',
      name: 'Ada',
      email: 'ada@example.com',
      reason: 'Need it',
      createdAt: '2027-01-01T00:00:00.000Z',
    },
  ],
  requestedFor: 'requester',
  grantedFor: null,
  filedBy: null,
  decidedBy: null,
  context: null,
}

function permissionPreview(
  outcome: 'grant' | 'workspace_grant' | 'policy',
  alreadyAvailable = false
) {
  return {
    resolutionKind: 'permission',
    request: { ...REQUEST, target: { kind: 'integration', id: 'slack' } },
    changes:
      outcome === 'policy'
        ? [{ configKey: 'allowedIntegrations', label: 'Blocks', before: [], after: ['slack'] }]
        : [],
    impact: { memberCount: 1, workspaceCount: 0, workspaceNames: [], truncated: false },
    fingerprint: `fp-${outcome}`,
    canApply: true,
    unavailableReason: null,
    newLimitCredits: null,
    group: { id: 'group-1', name: 'Basic' },
    currentLimitCredits: null,
    outcome,
    outcomes: ['grant', 'workspace_grant', 'policy'],
    appliesIn: outcome === 'grant' ? 'everywhere' : null,
    grant: null,
    grantPlaces: outcome === 'grant' ? { appliesEverywhere: true, workspaceIds: [] } : null,
    grantItems:
      outcome === 'grant'
        ? [{ key: 'integration:slack', label: 'Slack', includedForKey: null }]
        : null,
    alreadyAvailable,
  }
}

const MEMBERSHIP_PREVIEW = {
  resolutionKind: 'workspace_membership',
  request: {
    ...REQUEST,
    workspaceId: 'ws-1',
    target: { kind: 'workspace_membership', id: 'member', permission: 'read' },
  },
  changes: [],
  impact: { memberCount: 1, workspaceCount: 1, workspaceNames: [], truncated: false },
  fingerprint: 'fp-membership',
  canApply: true,
  unavailableReason: null,
  newLimitCredits: null,
  group: null,
  currentLimitCredits: null,
  membership: {
    workspace: { id: 'ws-1', name: 'Ops' },
    requestedPermission: 'read',
    currentPermission: null,
    appliedPermission: null,
  },
}

/** Answers previews from `preview`, holding any read `hold` returns true for, and records resolves. */
function serve(
  preview: (outcome: 'grant' | 'workspace_grant' | 'policy') => unknown,
  hold = (_n: number) => false
) {
  let previews = 0
  mockRequestJson.mockImplementation(
    (contract: unknown, args: { query?: { outcome?: string } }) => {
      if (contract === previewAccessRequestContract) {
        previews += 1
        if (hold(previews)) return new Promise(() => {})
        const outcome = args.query?.outcome
        return Promise.resolve(
          preview(outcome === 'policy' || outcome === 'workspace_grant' ? outcome : 'grant')
        )
      }
      if (contract === resolveAccessRequestContract)
        return Promise.resolve({ request: { ...REQUEST, status: 'fulfilled' }, changed: true })
      return Promise.resolve({ workspaces: [] })
    }
  )
}

function resolveBodies() {
  return mockRequestJson.mock.calls
    .filter(([contract]) => contract === resolveAccessRequestContract)
    .map(([, args]) => (args as { body: Record<string, unknown> }).body)
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(
    (element) => element.textContent?.trim() === label
  )
  if (!found) throw new Error(`No "${label}" button`)
  return found
}

async function settle(predicate: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (predicate()) return
    await act(async () => {
      await flushMacrotask()
    })
  }
  throw new Error('Condition never held')
}

function hasButton(label: string) {
  return [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === label)
}

const chooseOutcome = (label: string) => choose('Grant to this person', label)

/** Opens the dropdown now showing `current` and picks `label`. */
async function choose(current: string, label: string) {
  const trigger = button(current)
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    trigger.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
  })
  await settle(() => [...document.querySelectorAll('[role^="menuitem"]')].length > 0)
  const option = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((element) =>
    element.textContent?.includes(label)
  )
  if (!option) throw new Error(`No "${label}" option`)
  await act(async () => option.click())
}

describe('AccessRequestReview approval', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    mockRequestJson.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  async function render() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <AccessRequestReview organizationId='org-1' requestId='req-1' onClose={() => {}} />
        </QueryClientProvider>
      )
    )
  }

  it('approves a workspace’s request for the workspace, with the preview taken for it', async () => {
    serve((outcome) => {
      const preview = permissionPreview(outcome)
      return {
        ...preview,
        request: { ...preview.request, workspaceId: 'ws-1', requestedFor: 'workspace' },
      }
    })
    await render()
    await settle(() => hasButton('Approve'))
    await act(async () => button('Approve').click())
    await settle(() => resolveBodies().length === 1)
    expect(resolveBodies()[0]).toMatchObject({
      outcome: 'workspace_grant',
      expectedFingerprint: 'fp-workspace_grant',
    })
    expect(resolveBodies()[0]).not.toHaveProperty('appliesIn')
  })

  it('lets a reviewer choose another place after one where the person already has access', async () => {
    mockRequestJson.mockImplementation(
      (contract: unknown, args: { query?: { appliesIn?: string } }) => {
        if (contract === resolveAccessRequestContract)
          return Promise.resolve({ request: { ...REQUEST, status: 'fulfilled' }, changed: true })
        if (contract !== previewAccessRequestContract) return Promise.resolve({ workspaces: [] })
        const here = args.query?.appliesIn === 'workspace'
        const preview = permissionPreview('grant', here)
        return Promise.resolve({
          ...preview,
          request: { ...preview.request, workspaceId: 'ws-1' },
          appliesIn: here ? 'workspace' : 'everywhere',
          fingerprint: here ? 'fp-here' : 'fp-everywhere',
        })
      }
    )
    await render()
    await settle(() => hasButton('All their workspaces'))
    await choose('All their workspaces', 'Only this workspace')
    await settle(() => hasButton('Mark fulfilled'))
    await choose('Only this workspace', 'All their workspaces')
    await settle(() => hasButton('Approve') && !button('Approve').disabled)
    await act(async () => button('Approve').click())
    await settle(() => resolveBodies().length === 1)
    expect(resolveBodies()[0]).toMatchObject({
      appliesIn: 'everywhere',
      expectedFingerprint: 'fp-everywhere',
    })
  })

  it('keeps Apply disabled while the preview for a newly chosen outcome loads', async () => {
    serve(permissionPreview, (n) => n > 1)
    await render()
    await settle(() => hasButton('Approve'))

    await chooseOutcome('Allow for everyone under Basic')
    await settle(() => mockRequestJson.mock.calls.length >= 2)

    expect(button('Approve').disabled).toBe(true)
  })

  it('sends the picked end date with a grant, and drops it for the group outcome', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-01T12:00:00.000Z'))
    serve(permissionPreview)
    await render()
    await settle(() => hasButton('Approve'))

    await act(async () => button('No end date').click())
    await settle(() => hasButton('20'))
    await act(async () => button('20').click())
    await settle(() => hasButton('Clear'))
    await act(async () => button('Approve').click())
    await settle(() => resolveBodies().length === 1)
    expect(resolveBodies()[0]).toMatchObject({
      outcome: 'grant',
      endsAt: '2027-01-21T00:00:00.000Z',
    })

    await chooseOutcome('Allow for everyone under Basic')
    await settle(() => hasButton('Apply group change') && !button('Apply group change').disabled)
    await act(async () => button('Apply group change').click())
    await settle(() => resolveBodies().length === 2)
    expect(resolveBodies()[1]).toMatchObject({ outcome: 'policy' })
    expect(resolveBodies()[1]).not.toHaveProperty('endsAt')
    vi.useRealTimers()
  })

  it('marks a grant request fulfilled, with no end date, when the person already has the item', async () => {
    serve((outcome) => permissionPreview(outcome, outcome === 'grant'))
    await render()
    await settle(() => hasButton('Mark fulfilled'))

    await act(async () => button('Mark fulfilled').click())
    await settle(() => resolveBodies().length === 1)

    expect(resolveBodies()[0]).toMatchObject({ outcome: 'grant', expectedFingerprint: 'fp-grant' })
    expect(resolveBodies()[0]).not.toHaveProperty('endsAt')
  })

  it('can mark a request fulfilled after a date picked earlier has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-01-01T12:00:00.000Z'))
    serve((outcome) => permissionPreview(outcome, outcome === 'workspace_grant'))
    await render()
    await settle(() => hasButton('Approve'))
    await act(async () => button('No end date').click())
    await settle(() => hasButton('20'))
    await act(async () => button('20').click())
    await settle(() => hasButton('Clear'))

    vi.setSystemTime(new Date('2027-02-01T12:00:00.000Z'))
    await chooseOutcome('Grant to this workspace')
    await settle(() => hasButton('Mark fulfilled') && !button('Mark fulfilled').disabled)
    await act(async () => button('Mark fulfilled').click())
    await settle(() => resolveBodies().length === 1)
    expect(resolveBodies()[0]).not.toHaveProperty('endsAt')
    vi.useRealTimers()
  })

  it('reports no success when the request was already decided', async () => {
    const success = vi.spyOn(toast, 'success').mockReturnValue('toast')
    const info = vi.spyOn(toast, 'info').mockReturnValue('toast')
    mockRequestJson.mockImplementation((contract: unknown) =>
      Promise.resolve(
        contract === resolveAccessRequestContract
          ? {
              request: { ...permissionPreview('grant').request, status: 'declined' },
              changed: false,
            }
          : contract === previewAccessRequestContract
            ? permissionPreview('grant')
            : { workspaces: [] }
      )
    )
    await render()
    await settle(() => hasButton('Approve') && !button('Approve').disabled)
    await act(async () => button('Approve').click())
    await settle(() => success.mock.calls.length + info.mock.calls.length > 0)
    expect(success).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('already declined'))
    success.mockRestore()
    info.mockRestore()
  })

  it('sends no outcome or end date for a request that is not a permission', async () => {
    serve(() => MEMBERSHIP_PREVIEW)
    await render()
    await settle(() => hasButton('Add to workspace'))

    await act(async () => button('Add to workspace').click())
    await settle(() => resolveBodies().length === 1)

    expect(resolveBodies()[0]).not.toHaveProperty('outcome')
    expect(resolveBodies()[0]).not.toHaveProperty('endsAt')
  })
})
