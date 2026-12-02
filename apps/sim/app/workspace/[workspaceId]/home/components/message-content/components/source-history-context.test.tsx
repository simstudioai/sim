/** @vitest-environment jsdom */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockRecordOpen, mockRecordHistory } = vi.hoisted(() => ({
  mockRecordOpen: vi.fn(),
  mockRecordHistory: vi.fn(),
}))
vi.mock('@/lib/browser-agent/open-in-panel', () => ({
  shouldOpenInBrowserPanel: () => false,
  openInBrowserPanel: vi.fn(),
}))
vi.mock('@/hooks/queries/search-activity', () => ({
  useRecordSearchOpen: () => ({ mutate: mockRecordOpen }),
}))
vi.mock('@/hooks/queries/search-history', () => ({
  useRecordSearchHistory: () => ({ mutate: mockRecordHistory }),
}))

import {
  SourceHistoryProvider,
  SourceOpenSurfaceProvider,
  useSourceNavigation,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import type { SourceTagData } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'

const SOURCE: SourceTagData = {
  url: 'https://example.atlassian.net/wiki/spaces/ENG/pages/1',
  title: 'Release plan',
  connectorType: 'confluence',
}

function SourceLink({ source }: { source: SourceTagData }) {
  const navigate = useSourceNavigation(source)
  return (
    <a href={source.url} onClick={navigate}>
      {source.title}
    </a>
  )
}

/** Stops jsdom from navigating, after React has handled the click. */
function stayOnPage(event: MouseEvent) {
  event.preventDefault()
}

describe('source opens', () => {
  let root: Root
  let container: HTMLDivElement
  beforeEach(() => {
    document.addEventListener('click', stayOnPage)
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    mockRecordOpen.mockReset()
    mockRecordHistory.mockReset()
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.removeEventListener('click', stayOnPage)
  })
  const open = (children: ReactNode, inOrganization = true) => {
    act(() =>
      root.render(
        <SourceHistoryProvider
          organizationId={inOrganization ? 'org-1' : undefined}
          userId='user-1'
        >
          {children}
        </SourceHistoryProvider>
      )
    )
    act(() => container.querySelector<HTMLAnchorElement>('a')!.click())
  }

  it('counts an opened result toward its integration and the surface it was opened from', () => {
    open(
      <SourceOpenSurfaceProvider surface='assistant'>
        <SourceLink source={SOURCE} />
      </SourceOpenSurfaceProvider>
    )
    expect(mockRecordOpen).toHaveBeenCalledWith({
      connectorType: 'confluence',
      surface: 'assistant',
    })
    expect(mockRecordHistory).toHaveBeenCalledTimes(1)
  })

  it('counts no open outside a Search surface, for a source that is not a live integration, or outside an organization', () => {
    open(<SourceLink source={SOURCE} />)
    open(
      <SourceOpenSurfaceProvider surface='search'>
        <SourceLink source={{ ...SOURCE, connectorType: 'web' }} />
      </SourceOpenSurfaceProvider>
    )
    open(
      <SourceOpenSurfaceProvider surface='search'>
        <SourceLink source={SOURCE} />
      </SourceOpenSurfaceProvider>,
      false
    )
    expect(mockRecordOpen).not.toHaveBeenCalled()
  })
})
