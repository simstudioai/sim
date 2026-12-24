import {
  mothershipOrganizationChatsMock,
  mothershipOrganizationChatsMockFns,
} from '@sim/testing/mocks/mothership-organization-chats.mock'
import { simSearchConnectorsMock } from '@sim/testing/mocks/sim-search-connectors.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  list: vi.fn(),
  providers: vi.fn(),
  approve: vi.fn(),
  authorize: vi.fn(),
  prepare: vi.fn(),
}))
vi.mock('@/lib/mothership/chat/organization-chats', () => mothershipOrganizationChatsMock)
vi.mock('@/ee/sim-search/application/search-sources', () => ({
  listSearchSources: { execute: hoisted.list },
}))
vi.mock('@/ee/sim-search/application/search-integrations', () => ({
  listSearchIntegrations: { execute: hoisted.providers },
  approveSearchIntegration: { execute: hoisted.approve },
}))
vi.mock('@/ee/sim-search/application/sim-search', () => ({
  prepareSearchSource: { authorize: hoisted.authorize, execute: hoisted.prepare },
}))
vi.mock('@/lib/knowledge/connectors/search-connectors', () => ({
  ...simSearchConnectorsMock,
  SEARCH_SOURCE_TYPES: [
    ['google_drive', { name: 'Google Drive', mirrorsSourceAcls: true }],
    ['gmail', { name: 'Gmail' }],
  ],
  canConnectPersonally: () => true,
}))

import { organizationSearchSourcesServerTool as tool } from '@/lib/mothership/tools/server/search-sources'

const mocks = {
  ...hoisted,
  chat: mothershipOrganizationChatsMockFns.mockAuthorizeOrganizationChatDelegation,
}

const context = {
  userId: 'actual-actor',
  organizationId: 'actual-org',
  chatId: 'actual-chat',
  toolCallId: 'call',
  copilotToolExecution: true,
  requestMode: 'agent',
}
beforeEach(() => {
  mocks.chat.mockResolvedValue({})
  mocks.authorize.mockResolvedValue(undefined)
  mocks.list.mockResolvedValue({ sources: [], nextCursor: 'next' })
  mocks.approve.mockResolvedValue({ connectorType: 'gmail', approved: true, changed: true })
})
describe('Search source direct tool', () => {
  it('uses authenticated actor and org and forwards viewer-safe pagination', async () => {
    expect(await tool.execute({ action: 'list', cursor: 'previous' }, context)).toEqual({
      action: 'list',
      sources: [],
      nextCursor: 'next',
    })
    expect(mocks.list).toHaveBeenCalledWith({
      principal: expect.objectContaining({
        kind: 'organization_delegated',
        subjectUserId: 'actual-actor',
        organizationId: 'actual-org',
        audience: 'sim:knowledge',
        resourceScope: { chatId: 'actual-chat' },
      }),
      input: {
        organizationId: 'actual-org',
        cursor: 'previous',
        cursorRoute: {
          method: 'GET',
          path: '/api/knowledge/sim-search/sources',
          params: undefined,
        },
      },
    })
    expect(mocks.chat).toHaveBeenCalledBefore(mocks.list)
  })
  it('conceals sources not visible to the current actor', async () => {
    await expect(
      tool.execute({ action: 'get', connectorId: 'foreign' }, context)
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({
        input: {
          organizationId: 'actual-org',
          connectorId: 'foreign',
          cursorRoute: {
            method: 'GET',
            path: '/api/knowledge/sim-search/sources',
            params: undefined,
          },
        },
      })
    )
  })
  it('returns existing setup UI without creating an index, connecting or changing approval', async () => {
    expect(
      await tool.execute(
        { action: 'setup', connectorType: 'google_drive', accessMode: 'admin' },
        context
      )
    ).toEqual({
      action: 'setup',
      connectorType: 'google_drive',
      name: 'Google Drive',
      accessMode: 'admin',
      setupUrl: '/o/actual-org/settings/integrations?addConnector=google_drive',
      status: 'requires_user_setup',
    })
    expect(mocks.authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { organizationId: 'actual-org', connectorType: 'google_drive', accessMode: 'admin' },
      })
    )
    expect(mocks.prepare).not.toHaveBeenCalled()
    expect(mocks.approve).not.toHaveBeenCalled()
  })
  it('preserves member access in setup URLs', async () => {
    expect(
      await tool.execute(
        { action: 'setup', connectorType: 'gmail', accessMode: 'members' },
        context
      )
    ).toMatchObject({
      setupUrl: '/o/actual-org/settings/integrations?addConnector=gmail&source-access=members',
    })
  })
  it('turns a source on for grant holders only, without replacing its settings', async () => {
    mocks.approve.mockResolvedValueOnce({
      connectorType: 'gmail',
      approved: true,
      changed: false,
      audienceChange: { id: 'group', config: { hideTablesTab: true } },
    })
    expect(
      await tool.execute(
        { action: 'approve', connectorType: 'gmail', approved: true, audience: 'granted' },
        context
      )
    ).toEqual({
      action: 'approve',
      connectorType: 'gmail',
      approved: true,
      changed: true,
      audience: 'granted',
    })
    expect(mocks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        input: {
          organizationId: 'actual-org',
          connectorType: 'gmail',
          approved: true,
          audience: 'granted',
          turnOn: true,
        },
      })
    )
  })
  it('changes who can use a source without asking to turn it on', async () => {
    await tool.execute({ action: 'audience', connectorType: 'gmail', audience: 'granted' }, context)
    expect(mocks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        input: {
          organizationId: 'actual-org',
          connectorType: 'gmail',
          approved: true,
          audience: 'granted',
        },
      })
    )
  })
  it('rejects unsupported provider access modes', async () => {
    await expect(
      tool.execute({ action: 'setup', connectorType: 'gmail', accessMode: 'admin' }, context)
    ).rejects.toMatchObject({ code: 'validation' })
  })
  it('obeys the existing operation denial before returning setup', async () => {
    mocks.authorize.mockRejectedValueOnce(
      new Error('Organization administrator access is required')
    )
    await expect(
      tool.execute({ action: 'setup', connectorType: 'google_drive', accessMode: 'admin' }, context)
    ).rejects.toThrow('administrator')
    expect(mocks.prepare).not.toHaveBeenCalled()
  })
  it.each([
    { workspaceId: 'workspace' },
    { copilotToolExecution: false },
    { requestMode: 'workspace' },
    { requestMode: 'assistant' },
    { chatId: '' },
  ])('refuses invalid conversation context', async (change) => {
    await expect(tool.execute({ action: 'providers' }, { ...context, ...change })).rejects.toThrow()
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(mocks.providers).not.toHaveBeenCalled()
  })
  it('stops before source operations when current private chat access is revoked', async () => {
    mocks.chat.mockRejectedValueOnce(new Error('Conversation not found'))
    await expect(
      tool.execute({ action: 'approve', connectorType: 'gmail', approved: true }, context)
    ).rejects.toThrow('Conversation not found')
    expect(mocks.approve).not.toHaveBeenCalled()
  })
  it('rejects model-supplied scope and credentials', () => {
    expect(tool.inputSchema!.safeParse({ action: 'list', organizationId: 'forged' }).success).toBe(
      false
    )
    expect(
      tool.inputSchema!.safeParse({
        action: 'setup',
        connectorType: 'google_drive',
        accessMode: 'admin',
        token: 'secret',
      }).success
    ).toBe(false)
  })
})
