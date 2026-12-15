import { beforeEach, describe, expect, it, vi } from 'vitest'
import { executeGoogleWorkspaceAdminTool } from '@/lib/internal/google-workspace-admin/execute-tool'

const fetchMock = vi.fn<typeof fetch>()

async function updateUser(input: Record<string, unknown>) {
  const result = await executeGoogleWorkspaceAdminTool({
    toolId: 'google_workspace_admin_update_user',
    input: { accessToken: 'token', userKey: 'jane@example.com', ...input },
    headers: new Headers(),
    context: { workflowId: 'workflow-1' },
    requestId: 'request-1',
  })
  if (!(result instanceof Response)) throw new Error('Expected a JSON response')
  return { status: result.status, body: await result.json() }
}

function sentBody(call: number): unknown {
  return JSON.parse(String(fetchMock.mock.calls[call]?.[1]?.body))
}

describe('Update User', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  it('sends the entries it read back with only the requested change', async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          organizations: [{ primary: true, department: 'Sales', costCenter: 'CC-42' }],
        })
      )
      .mockResolvedValueOnce(Response.json({ id: '1' }))

    expect((await updateUser({ department: 'Engineering' })).status).toBe(200)
    expect(sentBody(1)).toEqual({
      organizations: [{ primary: true, department: 'Engineering', costCenter: 'CC-42' }],
    })
  })

  it('ignores fields the editor left blank, which arrive as null', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ id: '1' }))

    const result = await updateUser({ givenName: 'Jane', managerEmail: null, customSchemas: null })
    expect(result.status).toBe(200)
    expect(sentBody(0)).toEqual({ name: { givenName: 'Jane' } })
  })

  it.each([
    [
      'is refused',
      () => Response.json({ error: { message: 'Not Authorized' } }, { status: 403 }),
      403,
    ],
    ['is not JSON', () => new Response('<html></html>'), 502],
    ['is not an object', () => Response.json([]), 502],
  ])('writes nothing when the read of the user %s', async (_case, read, status) => {
    fetchMock.mockResolvedValueOnce(read())

    const result = await updateUser({ department: 'Engineering' })
    expect(result.status).toBe(status)
    expect(result.body.success).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects malformed custom fields before calling Google', async () => {
    const result = await updateUser({ department: 'Engineering', customSchemas: '{' })
    expect(result.body.error).toBe('customSchemas must be valid JSON')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
