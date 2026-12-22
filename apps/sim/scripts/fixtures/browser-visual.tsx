import { useEffect, useMemo, useState } from 'react'
import { TabStrip, type TabStripItem } from '@sim/emcn'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider, useTheme } from 'next-themes'
import {
  AppRouterContext,
  type AppRouterInstance,
} from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { PathParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import { createRoot } from 'react-dom/client'
import { browserTabTitle } from '@/lib/browser-agent/tab-label'
import {
  activateBrowserScope,
  initBrowserAgentTransport,
  sendBrowserPanelAction,
} from '@/lib/browser-agent/transport'
import { MOTHERSHIP_ADD_CONTEXT_EVENT } from '@/lib/mothership/events'
import { SessionContext, type SessionHookResult } from '@/app/_shell/providers/session-provider'
import {
  ChatPanelContent,
  ChatPanelLayout,
} from '@/app/workspace/[workspaceId]/home/components/chat-panel-layout'
import { WaitForUserCard } from '@/app/workspace/[workspaceId]/home/components/message-content/components/agent-group/wait-for-user-card'
import { BrowserSession } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-session'
import { BrowserTabIcon } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-registry/browser-tab-icon'
import { RESOURCE_HEADER_CLASSES } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tab-controls'
import {
  PromptEditor,
  usePromptEditor,
} from '@/app/workspace/[workspaceId]/home/components/user-input/components/prompt-editor'
import { handleMothershipAddContextEvent } from '@/app/workspace/[workspaceId]/home/components/user-input/mothership-context-event'
import { useMothershipResize } from '@/app/workspace/[workspaceId]/home/hooks/use-mothership-resize'
import { FeatureFlagsProvider } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { useBrowserSessionStore } from '@/stores/browser-session/store'

/**
 * Sim's real browser panel (toolbar, omnibox, find bar, downloads, page issues) under the tab
 * strip as the resource panel builds it for browser tabs, beside a chat column with the agent's
 * wait card and a composer that receives Ask about this page. The desktop's visual-review
 * captures and second-window spec drive it; the full resource strip is not used because its
 * resource lookups pull server-only modules into a browser bundle.
 */

/** A `?scope=` query opens another chat's browser, as a second app window does. */
const SCOPE = new URLSearchParams(location.search).get('scope') ?? 'browser-visual-review'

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

type FixtureGlobals = typeof globalThis & { setFixtureTheme?: (theme: 'light' | 'dark') => void }

function Composer() {
  const editor = usePromptEditor({ workspaceId: '' })
  useEffect(() => {
    const onAddContext = (event: Event) => handleMothershipAddContextEvent(event, editor)
    window.addEventListener(MOTHERSHIP_ADD_CONTEXT_EVENT, onAddContext)
    return () => window.removeEventListener(MOTHERSHIP_ADD_CONTEXT_EVENT, onAddContext)
  }, [editor])
  return (
    <div
      id='composer'
      className='rounded-2xl border border-[var(--border-1)] bg-[var(--white)] px-2.5 py-2 dark:bg-[var(--surface-4)]'
    >
      <PromptEditor editor={editor} placeholder='Ask Sim' className='max-h-[200px]' />
    </div>
  )
}

function Chat() {
  return (
    <section className='flex min-w-[min(400px,100%)] flex-1 flex-col gap-3 p-4' aria-label='Chat'>
      <div className='flex flex-1 flex-col justify-end gap-3'>
        <WaitForUserCard
          toolCallId='visual-review-wait'
          reason='Sign in to your account in the browser, then press Done.'
          waiting
          output={undefined}
        />
        <WaitForUserCard
          toolCallId='visual-review-wait-settled'
          reason='Approve the two-factor prompt on your phone.'
          waiting={false}
          output={{ outcome: 'done', instruction: 'Continue.' }}
        />
      </div>
      <Composer />
    </section>
  )
}

/** The browser tabs of the resource strip, built the way `ResourceTabs` builds them. */
function BrowserTabStrip() {
  const tabs = useBrowserSessionStore((state) => state.sessions[SCOPE]?.tabs)
  const activeTabId = useBrowserSessionStore((state) => state.sessions[SCOPE]?.activeTabId ?? null)
  const items = useMemo<TabStripItem[]>(
    () =>
      (tabs ?? []).map((tab) => ({
        id: tab.tabId,
        title: browserTabTitle(tab).trim() || 'Browser',
        icon: <BrowserTabIcon tabId={tab.tabId} scopeId={SCOPE} className='size-4 shrink-0' />,
        active: tab.tabId === activeTabId,
      })),
    [tabs, activeTabId]
  )
  return (
    <TabStrip
      tabs={items}
      variant='floating'
      dividers={false}
      className={RESOURCE_HEADER_CLASSES.stripGeometry}
      onSelect={(tabId) => sendBrowserPanelAction('switch-tab', { tabId, claim: false }, SCOPE)}
      onClose={(tabId) => sendBrowserPanelAction('close-tab', { tabId }, SCOPE)}
    />
  )
}

function Fixture() {
  const { setTheme } = useTheme()
  const [ready, setReady] = useState(false)
  const panel = useMothershipResize(SCOPE, { userId: 'visual-review', collapsed: false })
  useEffect(() => {
    ;(globalThis as FixtureGlobals).setFixtureTheme = setTheme
  }, [setTheme])
  useEffect(() => {
    initBrowserAgentTransport()
    void activateBrowserScope(SCOPE).then(() => setReady(true))
  }, [])
  return (
    <div className='h-screen' data-ready={ready || undefined}>
      <ChatPanelLayout
        collapsed={false}
        label='resource view'
        onToggle={() => undefined}
        onResize={panel.handleResizePointerDown}
        onResizeKeyDown={panel.handleResizeKeyDown}
        onResizeFocus={panel.handleResizeFocus}
        panel={
          <ChatPanelContent ref={panel.mothershipRef} collapsed={false}>
            {ready && (
              <div className='flex min-h-0 flex-1 flex-col'>
                <BrowserTabStrip />
                <BrowserSession visible scopeId={SCOPE} />
              </div>
            )}
          </ChatPanelContent>
        }
      >
        <Chat />
      </ChatPanelLayout>
    </div>
  )
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const root = document.getElementById('root')
if (!root) throw new Error('Missing fixture root')
createRoot(root).render(
  <AppRouterContext.Provider value={router}>
    <PathParamsContext.Provider value={{ workspaceId: 'visual-review' }}>
      <QueryClientProvider client={queryClient}>
        <SessionContext.Provider value={session}>
          <FeatureFlagsProvider
            flags={{
              dashboards: false,
              'workflow-tests': false,
              changelog: false,
              'mothership-model-selector': false,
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
