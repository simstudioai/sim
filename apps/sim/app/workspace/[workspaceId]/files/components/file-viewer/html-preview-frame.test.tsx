/** @vitest-environment jsdom */

import { act } from 'react'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildHtmlPreviewDocument,
  PreviewPanel,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-panel'

vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@/hooks/queries/workspace-files', () => ({
  useWorkspaceFileBinary: () => ({ data: undefined }),
}))

/** Longer than both the frame's time to answer and the typing debounce. */
const SETTLED_MS = 10_000

let container: HTMLDivElement
let root: Root
let visibility: DocumentVisibilityState
let resize: (width: number) => void

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 800, 600)
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: (entries: { contentRect: DOMRect }[]) => void) {
        resize = (width) => callback([{ contentRect: new DOMRect(0, 0, width, 600) }])
      }
      observe() {}
      disconnect() {}
    }
  )
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

function render(content: string, fileId = 'file-1') {
  act(() => {
    root.render(
      <PreviewPanel
        content={content}
        mimeType='text/html'
        filename='page.html'
        workspaceId='ws-1'
        fileId={fileId}
        fileKey={`${fileId}.html`}
      />
    )
  })
}

function frame(): HTMLIFrameElement {
  const iframe = container.querySelector('iframe')
  if (!iframe) throw new Error('preview frame did not mount')
  return iframe
}

function frameWindow(): Window & typeof globalThis {
  const { contentWindow } = frame()
  if (!contentWindow) throw new Error('preview frame has no window')
  return contentWindow as Window & typeof globalThis
}

/**
 * Runs the document's real bootstrap against the frame's window, which jsdom leaves unscripted, and
 * carries messages both ways with the `source` a browser would set.
 */
function runFrameBootstrap() {
  const target = frameWindow()
  const host = target.parent
  vi.spyOn(target, 'postMessage').mockImplementation((data: unknown) => {
    const event = new target.MessageEvent('message', { data, source: host })
    setTimeout(() => target.dispatchEvent(event), 0)
  })
  vi.spyOn(host, 'postMessage').mockImplementation((data: unknown) => {
    const event = new MessageEvent('message', { data, source: target })
    setTimeout(() => window.dispatchEvent(event), 0)
  })
  const script = buildHtmlPreviewDocument('').match(/<script>([\s\S]*?)<\/script>/)?.[1]
  if (!script) throw new Error('preview document has no bootstrap')
  new Function('window', 'document', 'parent', script)(target, target.document, host)
}

function switchTabAwayAndBack() {
  act(() => {
    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

function settle() {
  act(() => vi.advanceTimersByTime(SETTLED_MS))
}

describe('HTML preview frame', () => {
  it('keeps a frame that still answers after a tab switch', () => {
    render('<p>page</p>')
    const before = frame()
    runFrameBootstrap()
    settle()

    switchTabAwayAndBack()
    settle()

    expect(frame()).toBe(before)
  })

  it('keeps a frame whose document was still loading when it was asked', () => {
    render('<p>page</p>')
    const before = frame()

    switchTabAwayAndBack()
    runFrameBootstrap()
    settle()

    expect(frame()).toBe(before)
  })

  it('remounts a frame that no longer answers after a tab switch', () => {
    render('<p>page</p>')
    const before = frame()

    switchTabAwayAndBack()
    settle()

    expect(frame()).not.toBe(before)
  })

  it('does not take another window for the frame when judging whether it answered', () => {
    render('<p>page</p>')
    const before = frame()

    switchTabAwayAndBack()
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', { data: { __simPageAlive: true }, source: window })
      )
    })
    settle()

    expect(frame()).not.toBe(before)
  })

  it('does not remount while the tab is hidden again before the frame could answer', () => {
    render('<p>page</p>')
    const before = frame()

    switchTabAwayAndBack()
    act(() => {
      visibility = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
    })
    settle()

    expect(frame()).toBe(before)
  })

  it('remounts a page restored from the back/forward cache, once', () => {
    render('<p>page</p>')
    const before = frame()

    switchTabAwayAndBack()
    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    const restored = frame()
    expect(restored).not.toBe(before)

    settle()
    expect(frame()).toBe(restored)
  })

  it('keeps the frame while its panel is collapsed', () => {
    render('<p>page</p>')
    const before = frame()

    act(() => resize(0))
    act(() => resize(800))

    expect(frame()).toBe(before)
  })

  it('reloads once typing pauses, with the latest content', () => {
    render('<p>one</p>')

    render('<p>one t</p>')
    act(() => vi.advanceTimersByTime(100))
    render('<p>one two</p>')
    expect(frame().srcdoc).toContain('<p>one</p>')

    settle()
    expect(frame().srcdoc).toContain('<p>one two</p>')
  })

  it('never shows the previous file while the next one settles', () => {
    render('<p>first file</p>', 'file-1')
    render('<p>second file</p>', 'file-2')

    expect(frame().srcdoc).toContain('<p>second file</p>')
  })
})
