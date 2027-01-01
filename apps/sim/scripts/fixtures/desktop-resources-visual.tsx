import { useCallback, useEffect, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider, useTheme } from 'next-themes'
import {
  AppRouterContext,
  type AppRouterInstance,
} from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { PathParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import { createRoot } from 'react-dom/client'
import { activateBrowserScope, initBrowserAgentTransport } from '@/lib/browser-agent/transport'
import type { ChatResourceAddress, MothershipResource } from '@/lib/mothership/resources/types'
import { activateTerminalScope, initTerminalTransport } from '@/lib/terminal/transport'
import { SessionContext, type SessionHookResult } from '@/app/_shell/providers/session-provider'
import { ChatPanelLayout } from '@/app/workspace/[workspaceId]/home/components/chat-panel-layout'
import { MothershipResourcesProvider } from '@/app/workspace/[workspaceId]/home/components/mothership-resources-context'
import { MothershipView } from '@/app/workspace/[workspaceId]/home/components/mothership-view/mothership-view'
import {
  PromptEditor,
  usePromptEditor,
} from '@/app/workspace/[workspaceId]/home/components/user-input/components/prompt-editor'
import { useBrowserTabResources } from '@/app/workspace/[workspaceId]/home/hooks/use-browser-tab-resources'
import { useTerminalTabResources } from '@/app/workspace/[workspaceId]/home/hooks/use-terminal-tab-resources'
import { FeatureFlagsProvider } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { useIsMobile } from '@/hooks/use-is-mobile'

/**
 * The chat's real resource panel (`MothershipView`: the resource strip with its add control,
 * expand and close, over the live browser and terminal panels) beside a chat column, with the
 * desktop's browser tabs and terminals projected into the strip by the same hooks the chat uses.
 * The desktop's visual-review captures drive it; the chat's own state is stood in for by local
 * state, so the panel opens, expands, closes and selects the way the chat would ask it to.
 */

const SCOPE = 'desktop-resources-visual'
const WORKSPACE_ID = 'visual-review'

const router: AppRouterInstance = {
  back: () => undefined,
  forward: () => undefined,
  refresh: () => undefined,
  push: () => undefined,
  replace: () => undefined,
  prefetch: () => undefined,
  bfcacheId: 'visual-review',
}

const session: SessionHookResult = {
  data: null,
  isPending: false,
  error: null,
  refetch: async () => undefined,
}

type FixtureGlobals = typeof globalThis & {
  setFixtureTheme?: (theme: 'light' | 'dark') => void
  /** Selects a resource by its strip id (a browser tab id, or `terminal:<id>`). */
  showFixtureResource?: (resourceId: string) => void
}

function sameResource(a: ChatResourceAddress, b: ChatResourceAddress): boolean {
  return a.type === b.type && a.id === b.id
}

function Chat() {
  const editor = usePromptEditor({ workspaceId: '' })
  return (
    <section className='flex min-w-0 flex-1 flex-col gap-3 p-4' aria-label='Chat'>
      <div className='flex flex-1 flex-col justify-end gap-3 text-sm text-[var(--text-muted)]'>
        <p className='self-end rounded-2xl bg-[var(--surface-5)] px-3 py-2 text-[var(--text-primary)]'>
          Build the project and open the docs site.
        </p>
        <p>Running the build in a terminal and opening the docs in the browser.</p>
      </div>
      <div className='rounded-2xl border border-[var(--border)] bg-[var(--white)] px-2.5 py-2 dark:bg-[var(--surface-4)]'>
        <PromptEditor editor={editor} placeholder='Ask Sim' className='max-h-[200px]' />
      </div>
    </section>
  )
}

function ResourcePanelFixture() {
  const [resources, setResources] = useState<MothershipResource[]>([])
  const [selectedResourceId, setSelectedResourceId] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  /** As in the chat: on a phone-width window the open panel covers the conversation. */
  const coversChat = useIsMobile()
  const panelFullscreen = !collapsed && (fullscreen || coversChat)

  const addResource = useCallback((resource: MothershipResource) => {
    setResources((current) =>
      current.some((entry) => sameResource(entry, resource)) ? current : [...current, resource]
    )
  }, [])
  const removeResource = useCallback((resource: ChatResourceAddress) => {
    setResources((current) => current.filter((entry) => !sameResource(entry, resource)))
  }, [])
  const selectResource = useCallback((resourceId: string) => {
    setSelectedResourceId(resourceId)
    setCollapsed(false)
  }, [])

  useEffect(() => {
    ;(globalThis as FixtureGlobals).showFixtureResource = selectResource
  }, [selectResource])

  const live = (id: string | null) =>
    id !== null && resources.some((resource) => resource.id === id) ? id : null
  const activeResourceId = live(selectedResourceId) ?? resources.at(-1)?.id ?? null
  const tabOptions = {
    scopeId: SCOPE,
    resources,
    activeResourceId,
    selectedResourceId: live(selectedResourceId),
    addResource,
    removeResource,
    selectResource,
    onResourceEvent: selectResource,
  }
  useBrowserTabResources({ ...tabOptions, showResource: selectResource, receivesLinks: true })
  useTerminalTabResources(tabOptions)

  return (
    <ChatPanelLayout
      collapsed={collapsed}
      fullscreen={panelFullscreen}
      empty={resources.length === 0}
      onOpen={() => setCollapsed(false)}
      panel={
        <MothershipResourcesProvider
          selectResource={selectResource}
          addResource={addResource}
          removeResource={removeResource}
          reorderResources={setResources}
        >
          <MothershipView
            workspaceId={WORKSPACE_ID}
            chatId={SCOPE}
            desktopScopeId={SCOPE}
            resources={resources}
            activeResourceId={activeResourceId}
            isCollapsed={collapsed}
            isFullscreen={panelFullscreen}
            allowBuildControls
            onToggleFullscreen={coversChat ? undefined : () => setFullscreen(!fullscreen)}
            onClose={() => {
              setCollapsed(true)
              setFullscreen(false)
            }}
            onSummarize={() => undefined}
          />
        </MothershipResourcesProvider>
      }
    >
      <Chat />
    </ChatPanelLayout>
  )
}

function Fixture() {
  const { setTheme } = useTheme()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    ;(globalThis as FixtureGlobals).setFixtureTheme = setTheme
  }, [setTheme])
  useEffect(() => {
    initBrowserAgentTransport()
    initTerminalTransport()
    void Promise.all([activateBrowserScope(SCOPE), activateTerminalScope(SCOPE)]).then(() =>
      setReady(true)
    )
  }, [])
  return (
    <div className='h-screen' data-ready={ready || undefined}>
      {ready && <ResourcePanelFixture />}
    </div>
  )
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const root = document.getElementById('root')
if (!root) throw new Error('Missing fixture root')
createRoot(root).render(
  <AppRouterContext.Provider value={router}>
    <PathParamsContext.Provider value={{ workspaceId: WORKSPACE_ID }}>
      <QueryClientProvider client={queryClient}>
        <SessionContext.Provider value={session}>
          <FeatureFlagsProvider
            flags={{
              dashboards: false,
              'workflow-tests': false,
              changelog: false,
              'mothership-plan-mode': false,
            }}
          >
            <ThemeProvider attribute='class' defaultTheme='light' enableSystem={false}>
              <Fixture />
            </ThemeProvider>
          </FeatureFlagsProvider>
        </SessionContext.Provider>
      </QueryClientProvider>
    </PathParamsContext.Provider>
  </AppRouterContext.Provider>
)
