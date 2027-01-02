import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  activateBrowserScope,
  openUrlInNewBrowserTab,
  reportBrowserPanelBounds,
} from '@/lib/browser-agent/transport'
import {
  ChatPanelContent,
  ChatPanelControls,
  ChatPanelLayout,
} from '@/app/workspace/[workspaceId]/home/components/chat-panel-layout'

const SCOPE = 'chat-panel-fixture'

/**
 * The resource panel beside a chat column, at its default half and expanded, with a native browser
 * page laid over the panel's body the way the browser session lays it, so the desktop spec can
 * check the page follows every size change.
 */
function ChatPanelFixture() {
  const host = useRef<HTMLDivElement>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [browsing, setBrowsing] = useState(false)

  useEffect(() => {
    const element = host.current
    if (!browsing || !element) return
    const report = () => {
      const { x, y, width, height } = element.getBoundingClientRect()
      reportBrowserPanelBounds(
        width > 0 && height > 0 ? { x, y, width, height } : null,
        null,
        SCOPE
      )
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => observer.disconnect()
  }, [browsing])

  const startBrowser = async () => {
    await activateBrowserScope(SCOPE)
    await openUrlInNewBrowserTab(`${location.origin.replace('127.0.0.1', 'localhost')}/page`, SCOPE)
    setBrowsing(true)
  }
  const close = () => {
    setCollapsed(true)
    setFullscreen(false)
  }

  return (
    <div className='h-[600px]'>
      <ChatPanelLayout
        collapsed={collapsed}
        fullscreen={fullscreen}
        onOpen={() => setCollapsed(false)}
        panel={
          <ChatPanelContent collapsed={collapsed} fullscreen={fullscreen}>
            <div className='flex h-12 items-center justify-end px-2'>
              <ChatPanelControls
                fullscreen={fullscreen}
                onToggleFullscreen={() => setFullscreen(!fullscreen)}
                onClose={close}
              />
            </div>
            <div ref={host} className='flex-1'>
              Resource
            </div>
          </ChatPanelContent>
        }
      >
        <section aria-label='Chat' className='min-w-0 flex-1'>
          Chat
          <button onClick={() => void startBrowser()}>Start browser</button>
        </section>
      </ChatPanelLayout>
    </div>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing fixture root')
createRoot(root).render(
  <StrictMode>
    <ChatPanelFixture />
  </StrictMode>
)
