import { resetEnvFlagsMock } from '@sim/testing'
import {
  mothershipOrganizationChatsMock,
  mothershipOrganizationChatsMockFns,
} from '@sim/testing/mocks/mothership-organization-chats.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { accountWorkspaces, listIntegrations, liveAccounts } = vi.hoisted(() => ({
  liveAccounts: vi.fn(),
  listIntegrations: vi.fn(),
  accountWorkspaces: vi.fn(),
}))

vi.mock('@/lib/credentials/application/organization-account-workspaces', () => ({
  listOrganizationAccountWorkspaces: { execute: accountWorkspaces },
}))

vi.mock('@/lib/knowledge/live/application', () => ({
  listLiveSearchAccounts: { execute: liveAccounts },
}))

vi.mock('@/lib/mothership/chat/organization-chats', () => mothershipOrganizationChatsMock)
vi.mock('@/ee/sim-search/application/personal-search-integrations', () => ({
  listPersonalSearchIntegrations: { execute: listIntegrations },
}))

import { loadCopilotSearchIntegrations } from '@/lib/mothership/application/load-search-integrations'
import type { listPersonalSearchIntegrations } from '@/ee/sim-search/application/personal-search-integrations'

const authorizeChat = mothershipOrganizationChatsMockFns.mockAuthorizeOrganizationChatDelegation

type InventoryPage = Awaited<ReturnType<typeof listPersonalSearchIntegrations.execute>>

const context = {
  userId: 'person-1',
  organizationId: 'org-1',
  chatId: 'private-chat-1',
  messageId: 'message-1',
  userIsActing: true,
}
const emptyPage: InventoryPage = {
  connections: [],
  available: [],
  configuredAccountIds: [],
  completedCredentialId: null,
  nextCursor: null,
}

describe('loadCopilotSearchIntegrations', () => {
  beforeEach(() => {
    resetEnvFlagsMock()

    authorizeChat.mockResolvedValue(undefined)
    listIntegrations.mockResolvedValue(emptyPage)
    liveAccounts.mockResolvedValue({ backend: 'live', accounts: [] })
  })

  it('authorizes the private chat and reads only for the authenticated person and organization', async () => {
    expect(JSON.parse(await loadCopilotSearchIntegrations(context))).toMatchObject({
      connections: [],
      available: [],
    })
    const principal = authorizeChat.mock.calls[0][0].principal
    expect(principal).toMatchObject({
      kind: 'organization_delegated',
      serviceId: 'copilot',
      userIsActing: true,
      subjectUserId: 'person-1',
      organizationId: 'org-1',
      delegationId: 'message-1',
      audience: 'sim:knowledge',
      resourceScope: { chatId: 'private-chat-1' },
    })
    expect(listIntegrations).toHaveBeenCalledExactlyOnceWith({
      principal,
      input: { organizationId: 'org-1' },
    })
    expect(authorizeChat.mock.invocationCallOrder[0]).toBeLessThan(
      listIntegrations.mock.invocationCallOrder[0]
    )
  })

  it('does not read inventory when private-chat authorization fails', async () => {
    authorizeChat.mockRejectedValueOnce(new Error('Chat belongs to another person'))
    await expect(loadCopilotSearchIntegrations(context)).rejects.toThrow(
      'Chat belongs to another person'
    )
    expect(listIntegrations).not.toHaveBeenCalled()
  })

  it('rejects oversized prompt content instead of silently truncating it', async () => {
    listIntegrations.mockResolvedValueOnce({
      ...emptyPage,
      available: [
        {
          name: 'Gmail',
          description: 'x'.repeat(256 * 1024),
          target: { type: 'link', provider: 'google-email', connectorType: 'gmail' },
        },
      ],
    })
    await expect(loadCopilotSearchIntegrations(context)).rejects.toThrow('prompt size limit')
  })

  it('keeps workspace-usable accounts but drops their workspace lists when they would overflow the prompt', async () => {
    const accounts = Array.from({ length: 5 }, (_, index) => ({
      credentialId: `account-${index}`,
      displayName: `Account ${index}`,
      status: 'connected' as const,
      action: { type: 'link' as const, provider: 'jira', connectorType: 'jira' },
    }))
    listIntegrations.mockResolvedValueOnce({
      ...emptyPage,
      configuredAccountIds: accounts.map((account) => account.credentialId),
      connections: [
        {
          name: 'Jira',
          providerId: 'jira',
          connectorType: 'jira',
          description: '',
          accounts,
          connectionStatus: 'connected',
          action: null,
        },
      ],
    })
    const manyWorkspaces = Array.from({ length: 2000 }, (_, index) =>
      `workspace-${index}`.padEnd(36, '0')
    )
    accountWorkspaces.mockResolvedValueOnce(
      new Map([
        ...accounts.slice(0, 4).map((account) => [account.credentialId, manyWorkspaces] as const),
        ['account-4', []],
      ])
    )
    const inventory = JSON.parse(
      await loadCopilotSearchIntegrations({ ...context, actionAccountScope: 'workspace' })
    )
    expect(inventory.actionAccounts).toEqual(
      ['account-0', 'account-1', 'account-2', 'account-3'].map((credentialId) => ({
        credentialId,
        providerId: 'jira',
        displayName: expect.any(String),
        status: 'connected',
      }))
    )
    expect(inventory.connectionGuidance).not.toContain('workspaceIds')
    expect(inventory.connectionGuidance).toContain('Access settings allow its provider')
    expect(inventory.connectionGuidance).toContain("a workspace's own credentials are not limited")
    expect(inventory.connectionGuidance).toContain('credentialId only from actionAccounts')
  })

  it('offers an agent turn no action account when their workspaces cannot be read', async () => {
    listIntegrations.mockResolvedValueOnce({
      ...emptyPage,
      configuredAccountIds: ['account-0'],
      connections: [
        {
          name: 'Jira',
          providerId: 'jira',
          connectorType: 'jira',
          description: '',
          accounts: [
            {
              credentialId: 'account-0',
              displayName: 'Account 0',
              status: 'connected',
              action: { type: 'link', provider: 'jira', connectorType: 'jira' },
            },
          ],
          connectionStatus: 'connected',
          action: null,
        },
      ],
    })
    accountWorkspaces.mockRejectedValueOnce(new Error('Policy unavailable'))
    const inventory = JSON.parse(
      await loadCopilotSearchIntegrations({ ...context, actionAccountScope: 'workspace' })
    )
    expect(inventory.actionAccounts).toEqual([])
    expect(inventory.connections).toHaveLength(1)
    expect(inventory.connectionGuidance).toContain('credentialId only from actionAccounts')
  })

  it('stops loading when the turn is cancelled between pages', async () => {
    const controller = new AbortController()
    listIntegrations.mockImplementationOnce(async () => {
      controller.abort(new Error('Turn cancelled'))
      return { ...emptyPage, nextCursor: 'page-2' }
    })
    await expect(
      loadCopilotSearchIntegrations({ ...context, signal: controller.signal })
    ).rejects.toThrow('Turn cancelled')
    expect(listIntegrations).toHaveBeenCalledTimes(1)
  })
})
