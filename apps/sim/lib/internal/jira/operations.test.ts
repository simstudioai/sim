import {
  fileUtilsServerMock,
  fileUtilsServerMockFns,
} from '@sim/testing/mocks/file-utils-server.mock'
import { fileUtilsMock, fileUtilsMockFns } from '@sim/testing/mocks/file-utils.mock'
import {
  filesAuthorizationMock,
  filesAuthorizationMockFns,
} from '@sim/testing/mocks/files-authorization.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  request: vi.fn(),
}))

vi.mock('@/lib/internal/jira/client', () => ({
  createJiraClient: mocks.createClient,
}))

vi.mock('@/app/api/files/authorization', () => filesAuthorizationMock)

vi.mock('@/lib/uploads/utils/file', () => fileUtilsMock)

vi.mock('@/lib/uploads/utils/file.server', () => fileUtilsServerMock)

const { mockAssertToolFileAccess } = filesAuthorizationMockFns
const { mockProcessFilesToUserFiles } = fileUtilsMockFns
const { mockDownloadServableFileFromStorage } = fileUtilsServerMockFns

import { executeJiraAddAttachment, executeJiraWrite } from '@/lib/internal/jira/operations'

const client = {
  cloudId: 'cloud-1',
  issuePath: (path = '') => `https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/issue${path}`,
  request: mocks.request,
}

const context = {
  userId: 'user-1',
  workspaceId: 'workspace-1',
  fileReader: () => null,
  requestId: 'request-1',
  signal: new AbortController().signal,
}

/** The parsed JSON body of the `index`th Jira request; fails the test when it was never sent. */
function sentBody(index: number): { fields: Record<string, unknown> } {
  const call = mocks.request.mock.calls[index]
  if (!call) throw new Error(`Jira request ${index} was never sent`)
  return JSON.parse(String((call[1] as RequestInit).body))
}

describe('Jira operations', () => {
  beforeEach(() => {
    mocks.createClient.mockResolvedValue(client)
    mockAssertToolFileAccess.mockResolvedValue(null)
    mockProcessFilesToUserFiles.mockReturnValue([
      { key: 'workspace/file.txt', name: 'file.txt', size: 4, type: 'text/plain' },
    ])
    mockDownloadServableFileFromStorage.mockResolvedValue({
      buffer: Buffer.from('test'),
      contentType: 'text/plain',
    })
  })

  it('creates Jira fields, then preserves non-fatal assignment behavior', async () => {
    mocks.request
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        statusText: 'Created',
        text: '{"id":"100","key":"PROJ-1","self":"jira-self","fields":{"summary":"Created"}}',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        text: 'denied',
      })

    const result = await executeJiraWrite(
      {
        accessToken: 'token',
        domain: 'example.atlassian.net',
        projectId: 'PROJ',
        summary: 'Created',
        issueType: 'Bug',
        assignee: 'account-1',
        priority: 'High',
        labels: ['customer'],
      },
      context
    )

    const createInit = mocks.request.mock.calls[0]?.[1] as RequestInit
    expect(JSON.parse(String(createInit.body))).toEqual({
      fields: {
        project: { key: 'PROJ' },
        issuetype: { name: 'Bug' },
        summary: 'Created',
        priority: { name: 'High' },
        labels: ['customer'],
      },
    })
    expect(mocks.request.mock.calls[1]?.[0]).toContain('/PROJ-1/assignee')
    expect(result.output).toMatchObject({
      id: '100',
      issueKey: 'PROJ-1',
      summary: 'Created',
      url: 'https://example.atlassian.net/browse/PROJ-1',
    })
    expect(result.output).not.toHaveProperty('assigneeId')
  })

  it('keeps the explicit assignee ahead of a customFields assignee on create', async () => {
    mocks.request
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        statusText: 'Created',
        text: '{"id":"100","key":"PROJ-1","self":"jira-self","fields":{"summary":"Created"}}',
      })
      .mockResolvedValueOnce({ ok: true, status: 204, statusText: 'No Content', text: '' })

    await executeJiraWrite(
      {
        accessToken: 'token',
        domain: 'example.atlassian.net',
        projectId: 'PROJ',
        summary: 'Created',
        assignee: 'account-explicit',
        customFields: { assignee: { accountId: 'account-other' }, customfield_10020: 5 },
      },
      context
    )

    const createBody = sentBody(0)
    expect(createBody.fields).not.toHaveProperty('assignee')
    expect(createBody.fields.customfield_10020).toBe(5)
    const assignBody = sentBody(1)
    expect(assignBody).toEqual({ accountId: 'account-explicit' })
  })

  it('rejects unsafe attachment issue keys before file or provider work', async () => {
    await expect(
      executeJiraAddAttachment(
        {
          accessToken: 'token',
          domain: 'example.atlassian.net',
          issueKey: '../project',
          files: [{ key: 'workspace/file.txt', name: 'file.txt', size: 4 }],
        },
        context
      )
    ).rejects.toMatchObject({ status: 400 })

    expect(mockProcessFilesToUserFiles).not.toHaveBeenCalled()
    expect(mocks.createClient).not.toHaveBeenCalled()
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('fails closed when attachment access is denied', async () => {
    mockAssertToolFileAccess.mockResolvedValue(
      Response.json({ success: false, error: 'File not found' }, { status: 404 })
    )

    await expect(
      executeJiraAddAttachment(
        {
          accessToken: 'token',
          domain: 'example.atlassian.net',
          issueKey: 'PROJ-1',
          files: [{ key: 'workspace/file.txt', name: 'file.txt', size: 4 }],
        },
        context
      )
    ).rejects.toMatchObject({
      status: 404,
      body: { success: false, error: 'File not found' },
    })
    expect(mockDownloadServableFileFromStorage).not.toHaveBeenCalled()
    expect(mocks.request).not.toHaveBeenCalled()
  })
})
