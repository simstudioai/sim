import { copilotHttpMock, copilotHttpMockFns } from '@sim/testing'
import { createRouteContext } from '@sim/testing/helpers/http'
import {
  mothershipAsyncRunsMock,
  mothershipAsyncRunsMockFns,
} from '@sim/testing/mocks/mothership-async-runs.mock'
import {
  mothershipWorkspaceTargetMock,
  mothershipWorkspaceTargetMockFns,
} from '@sim/testing/mocks/mothership-workspace-target.mock'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationError } from '@/lib/core/orchestration/types'

vi.mock('@/lib/mothership/request/http', () => copilotHttpMock)
vi.mock('@/lib/mothership/application/workspace-target', () => mothershipWorkspaceTargetMock)
vi.mock('@/lib/mothership/async-runs/repository', () => mothershipAsyncRunsMock)

const { mockSavedLoginAvailable } = vi.hoisted(() => ({
  mockSavedLoginAvailable: vi.fn(async () => true),
}))
vi.mock('@/lib/desktop/application/availability', () => ({
  isSavedLoginSignInAllowedForChat: mockSavedLoginAvailable,
}))

import { POST } from './route'

const claimDesktopToolCall = mothershipAsyncRunsMockFns.mockClaimDesktopToolCall
const getAsyncToolCall = mothershipAsyncRunsMockFns.mockGetAsyncToolCall
const getRunSegment = mothershipAsyncRunsMockFns.mockGetRunSegment
const resolveInvocationWorkspace = mothershipWorkspaceTargetMockFns.mockResolveInvocationWorkspace

function request(toolCallId: unknown, claim = false): NextRequest {
  return new NextRequest('http://localhost:3000/api/desktop/tool/authorize', {
    method: 'POST',
    body: JSON.stringify({ toolCallId, claim }),
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('desktop tool authorization', () => {
  beforeEach(() => {
    resolveInvocationWorkspace.mockResolvedValue({ workspaceId: 'target' })
    copilotHttpMockFns.mockAuthenticateCopilotRequestSessionOnly.mockResolvedValue({
      userId: 'user-1',
      isAuthenticated: true,
    })
    getAsyncToolCall.mockResolvedValue({
      toolCallId: 'tool-1',
      runId: 'run-1',
      status: 'pending',
      toolName: 'read',
      args: { path: 'user-local/Project--mount-1/README.md', offset: 0, limit: 100 },
    })
    getRunSegment.mockResolvedValue({
      id: 'run-1',
      chatId: 'chat-1',
      userId: 'user-1',
      status: 'active',
    })
    claimDesktopToolCall.mockResolvedValue({ outcome: 'claimed' })
  })

  it('never hands over a saved-login call the chat permission group withholds', async () => {
    getAsyncToolCall.mockResolvedValue({
      toolCallId: 'login-tool',
      runId: 'run-1',
      status: 'pending',
      toolName: 'browser_fill_saved_login',
      args: { elementId: 4 },
    })
    mockSavedLoginAvailable.mockResolvedValueOnce(false)
    const withheld = await POST(request('login-tool'), createRouteContext({}))
    expect(withheld.status).toBe(403)
    expect(claimDesktopToolCall).not.toHaveBeenCalled()

    mockSavedLoginAvailable.mockResolvedValueOnce(true)
    const allowed = await POST(request('login-tool'), createRouteContext({}))
    expect(allowed.status).toBe(200)
  })

  it('never returns presentation activity as an executable browser argument', async () => {
    const fields = [{ elementId: 1, kind: 'text', text: 'a' }]
    getAsyncToolCall.mockResolvedValueOnce({
      toolCallId: 'form-tool',
      runId: 'run-1',
      status: 'pending',
      toolName: 'browser_fill_form',
      args: { activity: { description: 'Filling the form' }, fields },
    })

    const response = await POST(request('form-tool'), createRouteContext({}))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      chatId: 'chat-1',
      toolName: 'browser_fill_form',
      args: { fields },
    })
  })

  it("refuses a chat view's claim on a run bound to a desktop's background executor", async () => {
    getAsyncToolCall.mockResolvedValueOnce({
      toolCallId: 'bound-click',
      runId: 'run-1',
      status: 'pending',
      toolName: 'browser_click',
      args: { ref: 'e1' },
    })
    getRunSegment.mockResolvedValueOnce({
      id: 'run-1',
      chatId: 'chat-1',
      userId: 'user-1',
      status: 'active',
      desktopDeviceId: 'device-1',
    })

    const response = await POST(request('bound-click'), createRouteContext({}))
    expect(response.status).toBe(409)
  })

  it('rejects retired browser tools retained only for history', async () => {
    getAsyncToolCall.mockResolvedValueOnce({
      toolCallId: 'retired-browser-tool',
      runId: 'run-1',
      status: 'pending',
      toolName: 'browser_request_takeover',
      args: { reason: 'Legacy handoff' },
    })

    const response = await POST(request('retired-browser-tool'), createRouteContext({}))

    expect(response.status).toBe(403)
  })

  it.each([false, true])(
    'refuses native computer actions through generic desktop authorization with claim %s',
    async (claim) => {
      getAsyncToolCall.mockResolvedValueOnce({
        toolCallId: 'computer-tool',
        runId: 'run-1',
        status: 'pending',
        toolName: 'computer',
        args: { action: 'list_apps' },
      })
      expect((await POST(request('computer-tool', claim), createRouteContext({}))).status).toBe(403)
    }
  )

  it('rejects a replayed browser action after its pending row was claimed', async () => {
    getAsyncToolCall.mockResolvedValueOnce({
      toolCallId: 'browser-tool',
      runId: 'run-1',
      status: 'running',
      toolName: 'browser_click',
      args: { ref: 'e12' },
    })

    const response = await POST(request('browser-tool'), createRouteContext({}))
    expect(response.status).toBe(404)
  })

  it('rejects workspace VFS calls and mutating legacy local tools', async () => {
    getAsyncToolCall.mockResolvedValueOnce({
      runId: 'run-1',
      status: 'pending',
      toolName: 'read',
      args: { path: 'WORKSPACE.md' },
    })
    const workspaceRead = await POST(request('tool-1'), createRouteContext({}))
    expect(workspaceRead.status).toBe(403)

    getAsyncToolCall.mockResolvedValueOnce({
      runId: 'run-1',
      status: 'pending',
      toolName: 'local_stage_file',
      args: { uri: 'localfs://mount-1/secret.txt' },
    })
    const legacyMutation = await POST(request('tool-2'), createRouteContext({}))
    expect(legacyMutation.status).toBe(403)
  })

  it('rejects completed, missing, and cross-user tool calls', async () => {
    getAsyncToolCall.mockResolvedValueOnce({
      runId: 'run-1',
      status: 'completed',
      toolName: 'read',
      args: { path: 'user-local/Project--mount-1/README.md' },
    })
    expect((await POST(request('tool-1'), createRouteContext({}))).status).toBe(404)

    getAsyncToolCall.mockResolvedValueOnce(null)
    expect((await POST(request('missing'), createRouteContext({}))).status).toBe(404)

    getRunSegment.mockResolvedValueOnce({ id: 'run-1', userId: 'user-2', status: 'active' })
    expect((await POST(request('tool-2'), createRouteContext({}))).status).toBe(403)
  })

  it('rejects a pending tool after its run was aborted or returned early', async () => {
    getRunSegment.mockResolvedValueOnce({
      id: 'run-1',
      userId: 'user-1',
      status: 'cancelled',
    })
    expect((await POST(request('cancelled-tool'), createRouteContext({}))).status).toBe(404)

    getRunSegment.mockResolvedValueOnce({
      id: 'run-1',
      userId: 'user-1',
      status: 'complete',
    })
    expect((await POST(request('completed-run-tool'), createRouteContext({}))).status).toBe(404)
  })

  it('claims an org-view import once and permits chunks only under that claim', async () => {
    const args = { path: '~/Documents/project', targetWorkspaceId: 'target' }
    const tool = {
      toolCallId: 'import-1',
      runId: 'run-1',
      toolName: 'import_local_files',
      args,
      status: 'pending',
    }
    getAsyncToolCall.mockResolvedValue(tool)
    getRunSegment.mockResolvedValue({
      id: 'run-1',
      userId: 'user-1',
      chatId: 'chat-1',
      organizationId: 'org-1',
      status: 'active',
    })
    expect((await POST(request('import-1'), createRouteContext({}))).status).toBe(404)
    expect((await POST(request('import-1', true), createRouteContext({}))).status).toBe(200)
    expect(resolveInvocationWorkspace).toHaveBeenCalledWith(
      {
        userId: 'user-1',
        userIsActing: false,
        chatId: 'chat-1',
        organizationId: 'org-1',
        workspaceId: undefined,
      },
      'target'
    )
    getAsyncToolCall.mockResolvedValue({ ...tool, status: 'running', claimedBy: 'desktop-files' })
    expect((await POST(request('import-1', true), createRouteContext({}))).status).toBe(409)
    expect((await POST(request('import-1'), createRouteContext({}))).status).toBe(200)
    getAsyncToolCall.mockResolvedValue({ ...tool, status: 'running', claimedBy: 'sim-stream' })
    expect((await POST(request('import-1'), createRouteContext({}))).status).toBe(404)
  })

  it('rejects inaccessible destinations and lost import claims before exposing files', async () => {
    getAsyncToolCall.mockResolvedValue({
      toolCallId: 'import-1',
      runId: 'run-1',
      status: 'pending',
      toolName: 'import_local_files',
      args: { path: '~/file', targetWorkspaceId: 'outside-org' },
    })
    resolveInvocationWorkspace.mockRejectedValueOnce(
      new OrchestrationError('not_found', 'Workspace not found')
    )
    expect((await POST(request('import-1', true), createRouteContext({}))).status).toBe(404)
    claimDesktopToolCall.mockResolvedValueOnce({ outcome: 'existing' })
    expect((await POST(request('import-1', true), createRouteContext({}))).status).toBe(409)
  })

  it('authenticates before parsing and rejects malformed IDs', async () => {
    copilotHttpMockFns.mockAuthenticateCopilotRequestSessionOnly.mockResolvedValueOnce({
      userId: null,
      isAuthenticated: false,
    })
    expect((await POST(request('tool-1'), createRouteContext({}))).status).toBe(401)
    expect(getAsyncToolCall).not.toHaveBeenCalled()

    expect((await POST(request('bad\u0000id'), createRouteContext({}))).status).toBe(400)
    expect(getAsyncToolCall).not.toHaveBeenCalled()
  })
})
