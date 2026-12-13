import {
  createDelegatedPrincipal,
  createPersonalApiKeyPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { posthogServerMock, posthogServerMockFns } from '@sim/testing/mocks/posthog-server.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/posthog/server', () => posthogServerMock)

import { recordWorkspaceSourceApplied } from '@/lib/workspace-source/application/analytics'

const capture = posthogServerMockFns.mockCaptureServerEvent
const facts = {
  principal: createPersonalApiKeyPrincipal({ userId: 'user-1' }),
  client: 'cli',
  workspaceId: 'ws-1',
}

const planned = [
  { kind: 'table', action: 'create' },
  { kind: 'table', action: 'noop' },
  { kind: 'skill', action: 'noop' },
  { kind: 'workflow', action: 'update' },
  { kind: 'workflow', action: 'adopt' },
  { kind: 'secret', action: 'delete' },
] as const

describe('recordWorkspaceSourceApplied', () => {
  beforeEach(() => capture.mockClear())

  it('attributes a Copilot apply to its subject and records nothing for a workspace key', () => {
    recordWorkspaceSourceApplied(
      {
        ...facts,
        client: undefined,
        principal: createDelegatedPrincipal({ subjectUserId: 'user-9', workspaceId: 'ws-1' }),
      },
      planned,
      { applied: [] }
    )
    recordWorkspaceSourceApplied(
      { ...facts, principal: createWorkspaceApiKeyPrincipal({ workspaceId: 'ws-1' }) },
      planned,
      { applied: [] }
    )

    expect(capture.mock.calls.map(([userId, , properties]) => [userId, properties.source])).toEqual(
      [['user-9', 'copilot']]
    )
  })
})
