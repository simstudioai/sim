/** @vitest-environment jsdom */

import { act, type ComponentProps, type ReactNode } from 'react'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import {
  createMockDeploymentShape,
  deploymentShapeMock,
  deploymentShapeMockFns,
} from '@sim/testing/mocks/deployment-shape.mock'
import { integrationMatcherMock } from '@sim/testing/mocks/integration-matcher.mock'
import { kbConnectorsQueriesMock } from '@sim/testing/mocks/kb-connectors-queries.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import {
  organizationProviderMock,
  organizationProviderMockFns,
} from '@sim/testing/mocks/organization-provider.mock'
import {
  createMutationResultMock,
  createQueryResultMock,
  reactQueryMock,
  reactQueryMockFns,
} from '@sim/testing/mocks/react-query.mock'
import { toRecord } from '@sim/utils/object'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AuthorizedAppsPage } from '@/lib/api/contracts/user'
import { useMothershipDraftsStore } from '@/stores/mothership-drafts/store'

const mocks = vi.hoisted(() => ({
  plan: false,
  resourcePanel: vi.fn(),
  chat: vi.fn(),
  composer: vi.fn(),
  renderer: vi.fn(),
  markRead: vi.fn(),
  send: vi.fn(),
  apiKeys: vi.fn(),
  authorizedApps: vi.fn(),
  fetchNextPage: vi.fn(),
  addResource: vi.fn(),
  selectResource: vi.fn(),
  activeResource: null as string | null,
}))
vi.mock('@/app/workspace/[workspaceId]/providers/feature-flags-provider', () => ({
  useFeatureFlag: (name: string) => (name === 'mothership-plan-mode' ? mocks.plan : false),
}))
vi.mock('@/lib/core/config/deployment-shape', () => deploymentShapeMock)
vi.mock('@/blocks/integration-matcher', () => integrationMatcherMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@tanstack/react-query', () => reactQueryMock)
vi.mock('@/app/workspace/[workspaceId]/home/hooks/use-resource-panel', () => ({
  useResourcePanelController: () => ({
    onResourceEvent: undefined,
    activeResourceState: [mocks.activeResource, mocks.selectResource],
    activeResourceParam: mocks.activeResource,
    setActiveResourceUrl: mocks.selectResource,
  }),
  useChatResourcePanel: () => ({
    isResourceCollapsed: true,
    addResourceFromUser: mocks.addResource,
    prepareResourceViewForAgentTurn: vi.fn(),
  }),
}))
vi.mock('@/app/workspace/[workspaceId]/home/components/chat-resource-panel', () => ({
  ChatResourcePanel: mocks.resourcePanel,
}))
vi.mock('@/lib/auth/client', () => authClientMock)
vi.mock('@/app/o/[organizationId]/providers/organization-provider', () => organizationProviderMock)
vi.mock('@/app/workspace/[workspaceId]/home/hooks/use-chat', () => ({
  getMothershipUseChatOptions: (options: object) => ({ ...options, mothership: true }),
  useChat: mocks.chat,
}))
vi.mock('@/hooks/queries/mothership-chats', () => ({
  useMarkMothershipChatRead: () => ({ mutate: mocks.markRead }),
}))
vi.mock('@/app/workspace/[workspaceId]/home/components/user-input', () => ({
  UserInput: mocks.composer,
}))
vi.mock('@/app/workspace/[workspaceId]/home/components/suggested-actions', () => ({
  SuggestedActions: ({ onSelectPrompt }: { onSelectPrompt: (prompt: string) => void }) => (
    <button onClick={() => onSelectPrompt('Create a CRM with sample data.')}>
      Suggested actions
    </button>
  ),
}))
vi.mock('@/hooks/queries/kb/connectors', () => kbConnectorsQueriesMock)
vi.mock('@/hooks/queries/api-keys', () => ({ useApiKeys: mocks.apiKeys }))
vi.mock('@/hooks/queries/oauth-provider', () => ({ useAuthorizedApps: mocks.authorizedApps }))
vi.mock('@/app/workspace/[workspaceId]/home/components/mothership-chat', () => ({
  MothershipChat: mocks.renderer,
}))

import { OrganizationConversation } from '@/app/o/[organizationId]/components/organization-conversation'
import type { UserInput } from '@/app/workspace/[workspaceId]/home/components/user-input'

const mockSession = authClientMockFns.mockUseSession
const mockContext = organizationProviderMockFns.mockUseOrganizationContext
const deploymentShape = () => createMockDeploymentShape()
deploymentShapeMockFns.mockUseDeploymentShape.mockImplementation(deploymentShape)
deploymentShapeMockFns.mockGetDeploymentShape.mockImplementation(deploymentShape)

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  reactQueryMockFns.mockUseQuery.mockReturnValue(createQueryResultMock())
  reactQueryMockFns.mockUseMutation.mockReturnValue(createMutationResultMock())
  useMothershipDraftsStore.setState({ drafts: {} })
  mocks.plan = false
  mocks.activeResource = null
  mockSession.mockReturnValue({ data: { user: { id: 'reader' } } })
  mocks.resourcePanel.mockImplementation(({ children }: { children: ReactNode }) => children)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mockContext.mockReturnValue({
    organization: { id: 'organization-a', name: 'Acme' },
    searchAccess: { memberScoped: true },
    mothershipAvailable: true,
    canBuild: true,
    viewer: { userId: 'reader', isAdmin: false, canUseSearchMcp: true },
  })
  mocks.apiKeys.mockReturnValue({ data: { personalKeys: [] } })
  mockAuthorizedApps([{ apps: [], nextCursor: null }])
  mocks.chat.mockReturnValue({
    messages: [],
    resources: [],
    isChatHistoryPending: true,
    sendMessage: mocks.send,
  })

  mocks.composer.mockReturnValue(<div>Question composer</div>)
  mocks.renderer.mockReturnValue(<div>Chat history</div>)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})
function renderHome(element: ReactNode, searchParams = '') {
  root.render(
    <NuqsTestingAdapter hasMemory searchParams={searchParams}>
      {element}
    </NuqsTestingAdapter>
  )
}
function composerProps(): ComponentProps<typeof UserInput> {
  const call = mocks.composer.mock.lastCall
  if (!call) throw new Error('Composer has not rendered')
  return call[0]
}

function mockAuthorizedApps(
  pages: AuthorizedAppsPage[],
  state: { isFetching?: boolean; isError?: boolean } = {}
) {
  mocks.authorizedApps.mockReturnValue({
    data: { pages },
    fetchNextPage: mocks.fetchNextPage,
    hasNextPage: Boolean(pages.at(-1)?.nextCursor),
    isFetching: false,
    isError: false,
    ...state,
  })
}

it('isolates saved drafts by user, organization, and conversation', async () => {
  mocks.renderer.mockImplementation(({ composer }: { composer: ReactNode }) => composer)
  const draftKey = async (chatId: string) => {
    await act(async () =>
      renderHome(<OrganizationConversation chatId={chatId} requestMode='assistant' />)
    )
    return composerProps().draftScopeKey
  }
  const chatA = await draftKey('chat-a')
  expect(await draftKey('chat-b')).not.toBe(chatA)
  expect(await draftKey('chat-a')).toBe(chatA)
  const readerContext = toRecord(mockContext())
  mockContext.mockReturnValue({
    ...readerContext,
    viewer: { ...toRecord(readerContext.viewer), userId: 'other-user' },
  })
  const otherUser = await draftKey('chat-a')
  mockContext.mockReturnValue({
    ...readerContext,
    organization: { id: 'other-org', name: 'Other' },
  })
  const otherOrganization = await draftKey('chat-a')
  expect(new Set([chatA, otherUser, otherOrganization]).size).toBe(3)
})

it('keeps the shown mode in the URL when a hidden conversation admits its chat', async () => {
  window.history.replaceState(null, '', '/o/organization-a/home?mode=search')
  const admitted: Array<(chatId: string) => void> = []
  mocks.chat.mockImplementation(
    (
      _owner: unknown,
      _chatId: unknown,
      options: { onChatIdResolved?: (chatId: string) => void; getChatUrl?: (id: string) => string }
    ) => {
      // useChat's new-chat URL contract: the surface's callback, else its URL, else the chat path.
      admitted.push((chatId) => {
        if (options.onChatIdResolved) return options.onChatIdResolved(chatId)
        const url = options.getChatUrl?.(chatId) ?? `/o/organization-a/chat/${chatId}`
        window.history.replaceState(null, '', url)
      })
      return {
        messages: [{ id: 'sent', role: 'user', content: 'Hello' }],
        resources: [],
        isChatHistoryPending: false,
        sendMessage: mocks.send,
      }
    }
  )
  const show = (requestMode: 'agent' | 'assistant', active: boolean) =>
    act(async () =>
      renderHome(<OrganizationConversation requestMode={requestMode} active={active} />)
    )
  const location = () => `${window.location.pathname}${window.location.search}`

  await show('agent', false)
  await act(async () => admitted.at(-1)?.('agent-chat'))
  expect(location()).toBe('/o/organization-a/home?mode=search')
  await show('agent', true)
  expect(location()).toBe('/o/organization-a/chat/agent-chat')

  await act(async () => root.unmount())
  root = createRoot(container)
  window.history.replaceState(null, '', '/o/organization-a/home?mode=agent')
  await show('assistant', false)
  await act(async () => admitted.at(-1)?.('assistant-chat'))
  expect(location()).toBe('/o/organization-a/home?mode=agent')
  await show('assistant', true)
  expect(location()).toBe('/o/organization-a/search/chat/assistant-chat?mode=assistant')
  window.history.replaceState(null, '', '/')
})
