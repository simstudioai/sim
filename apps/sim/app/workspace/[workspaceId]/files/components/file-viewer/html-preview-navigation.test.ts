/** @vitest-environment jsdom */

import { act, createElement } from 'react'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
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
vi.mock('@/components/code-editor/code-editor', () => ({
  CodeEditor: ({ value, readOnly }: { value: string; readOnly?: boolean }) =>
    createElement('textarea', { value, readOnly, onChange: () => {} }),
}))

it('keeps fragment navigation local, decodes targets and preserves external handoff', () => {
  const html = buildHtmlPreviewDocument('<html><head></head><body></body></html>')
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
  expect(script).toBeDefined()
  document.body.innerHTML =
    '<a href="#section">Section</a><section id="section" tabindex="-1"></section><a href="#long%20name">Encoded</a><section id="long name" tabindex="-1"></section><a href="#missing">Missing</a><a href="https://example.com/help">External</a><a href="mailto:help@example.com">Mail</a><a href="tel:+15550100">Call</a>'
  const localLocation = { hash: '' }
  const scroll = vi.fn()
  const handoff = vi.fn()
  const listeners: Array<[string, EventListener]> = []
  const scopedDocument = {
    getElementById: document.getElementById.bind(document),
    addEventListener: (name: string, listener: EventListener) => listeners.push([name, listener]),
  }
  for (const section of document.querySelectorAll('section')) section.scrollIntoView = scroll
  new Function('document', 'location', 'Element', 'HTMLAnchorElement', 'parent', script!)(
    scopedDocument,
    localLocation,
    Element,
    HTMLAnchorElement,
    { postMessage: handoff }
  )
  handoff.mockClear()
  const click = listeners.find(([name]) => name === 'click')![1]
  for (const [index, hash, focused] of [
    [0, '#section', 'section'],
    [1, '#long%20name', 'long name'],
    [2, '#missing', 'long name'],
  ] as const) {
    const event = new MouseEvent('click', { cancelable: true })
    Object.defineProperty(event, 'target', { value: document.querySelectorAll('a')[index] })
    click(event)
    expect(event.defaultPrevented).toBe(true)
    expect(localLocation.hash).toBe(hash)
    expect(document.activeElement?.id).toBe(focused)
  }
  expect(scroll).toHaveBeenCalledTimes(2)
  expect(handoff).not.toHaveBeenCalled()
  for (const [index, href] of [
    [3, 'https://example.com/help'],
    [4, 'mailto:help@example.com'],
    [5, 'tel:+15550100'],
  ] as const) {
    const event = new MouseEvent('click', { cancelable: true })
    Object.defineProperty(event, 'target', { value: document.querySelectorAll('a')[index] })
    click(event)
    expect(event.defaultPrevented).toBe(true)
    expect(handoff).toHaveBeenLastCalledWith(
      { __simPageNav: href },
      { targetOrigin: '*', includeUserActivation: true }
    )
  }
})

describe('a mounted preview', () => {
  let container: HTMLDivElement
  let root: Root
  let openWindow: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    )
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 800, 600)
    )
    openWindow = vi.spyOn(window, 'open').mockReturnValue(null)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  async function render(content: string, isStreaming = false) {
    await act(async () => {
      root.render(
        createElement(PreviewPanel, {
          content,
          isStreaming,
          mimeType: 'text/html',
          filename: 'page.html',
          workspaceId: 'ws-1',
          fileId: 'file-1',
          fileKey: 'page.html',
        })
      )
    })
  }

  function frameWindow(): Window {
    const frame = container.querySelector('iframe')?.contentWindow
    if (!frame) throw new Error('preview frame did not mount')
    return frame
  }

  /** `clicked` is the activation Chromium attaches; left out, the event is another browser's. */
  async function post(data: unknown, source: MessageEventSource | null, clicked?: boolean) {
    const event = new MessageEvent('message', { data, source })
    if (clicked !== undefined) {
      Object.defineProperty(event, 'userActivation', { value: { isActive: clicked } })
    }
    await act(async () => {
      window.dispatchEvent(event)
    })
  }

  it('honors handoffs only from its own frame', async () => {
    await render('<p>page</p>')
    const routerPush = nextNavigationMockFns.router.push
    const foreignFrame = document.createElement('iframe')
    document.body.append(foreignFrame)
    await post({ __simPageNav: 'https://attacker.example/login' }, foreignFrame.contentWindow, true)
    await post({ __simPageNav: 'https://attacker.example/login' }, null, true)
    await post({ __simPageNav: '/workspace/victim/files' }, window, true)
    await post({ __simPageNav: 'mailto:a@attacker.example' }, foreignFrame.contentWindow, true)
    await post({ __simPageBlocked: 'https://cdn.example' }, foreignFrame.contentWindow)
    foreignFrame.remove()
    expect(openWindow).not.toHaveBeenCalled()
    expect(routerPush).not.toHaveBeenCalled()
    expect(container.querySelector('[role="status"]')).toBeNull()

    await post({ __simPageNav: 'https://example.com/help' }, frameWindow(), true)
    await post({ __simPageNav: '/workspace/ws-1/files' }, frameWindow(), true)
    expect(openWindow).toHaveBeenCalledWith(
      'https://example.com/help',
      '_blank',
      'noopener,noreferrer'
    )
    expect(routerPush).toHaveBeenCalledWith('/workspace/ws-1/files')
  })

  it('follows no link the frame posts without a click, when the browser can tell', async () => {
    await render('<p>page</p>')
    const routerPush = nextNavigationMockFns.router.push
    const links = ['/workspace/ws-1/files', 'https://example.com/help', 'mailto:a@example.com']
    for (const href of links) await post({ __simPageNav: href }, frameWindow(), false)
    await post({ __simPageAlive: true }, frameWindow(), true)
    expect(routerPush).not.toHaveBeenCalled()
    expect(openWindow).not.toHaveBeenCalled()

    for (const href of links) await post({ __simPageNav: href }, frameWindow(), true)
    expect(routerPush).toHaveBeenCalledOnce()
    expect(openWindow).toHaveBeenCalledTimes(2)
  })

  it("falls back to the host's activation when the browser does not attach the frame's", async () => {
    const userActivation = { isActive: false }
    vi.stubGlobal('navigator', { userActivation })
    await render('<p>page</p>')
    const routerPush = nextNavigationMockFns.router.push
    const links = ['/workspace/ws-1/files', 'https://example.com/help']
    for (const href of links) await post({ __simPageNav: href }, frameWindow())
    expect(routerPush).not.toHaveBeenCalled()
    expect(openWindow).not.toHaveBeenCalled()

    userActivation.isActive = true
    for (const href of links) await post({ __simPageNav: href }, frameWindow())
    expect(routerPush).toHaveBeenCalledOnce()
    expect(openWindow).toHaveBeenCalledOnce()
  })

  it('opens only paths that resolve inside a workspace in the app', async () => {
    await render('<p>page</p>')
    const routerPush = nextNavigationMockFns.router.push
    const follow = (href: string) => post({ __simPageNav: href }, frameWindow(), true)
    await follow('/workspace/../api/auth/sign-out')
    await follow('/workspace/%2e%2e/api/auth/sign-out')
    await follow('/workspace/..\\api/auth/sign-out')
    expect(routerPush).not.toHaveBeenCalled()
    expect(openWindow).not.toHaveBeenCalled()

    await follow(`${window.location.origin}/workspace/ws-1/tables?q=a#row`)
    expect(routerPush.mock.calls).toEqual([['/workspace/ws-1/tables?q=a#row']])
  })

  it('opens one mail or phone app per click', async () => {
    await render('<p>page</p>')
    await post({ __simPageNav: `mailto:${'a'.repeat(5_000)}@example.com` }, frameWindow(), true)
    expect(openWindow).not.toHaveBeenCalled()

    await post({ __simPageNav: 'mailto:a@example.com' }, frameWindow(), true)
    await post({ __simPageNav: 'mailto:b@example.com' }, frameWindow(), true)
    await post({ __simPageNav: 'tel:+15550100' }, frameWindow(), true)
    expect(openWindow.mock.calls).toEqual([['mailto:a@example.com', '_self']])

    vi.advanceTimersByTime(5_001)
    await post({ __simPageNav: 'tel:+15550100' }, frameWindow(), true)
    expect(openWindow).toHaveBeenLastCalledWith('tel:+15550100', '_self')
  })

  it("does not take the host's own click for one in the frame when the browser cannot tell", async () => {
    vi.stubGlobal('navigator', { userActivation: { isActive: true } })
    await render('<p>page</p>')
    await post({ __simPageNav: 'mailto:a@example.com' }, frameWindow())
    vi.advanceTimersByTime(5_001)
    window.dispatchEvent(new Event('pointerdown'))
    await post({ __simPageNav: 'mailto:a@example.com' }, frameWindow())
    expect(openWindow).not.toHaveBeenCalled()

    vi.advanceTimersByTime(5_001)
    await post({ __simPageNav: 'mailto:a@example.com' }, frameWindow())
    expect(openWindow).toHaveBeenCalledOnce()
  })

  it('says once that other sites were blocked, in its own words, until the page changes', async () => {
    await render('<p>page</p>')
    await post({ __simPageBlocked: window.location.origin }, frameWindow())
    await post({ __simPageBlocked: { toString: 'x' } }, frameWindow())
    expect(container.querySelector('[role="status"]')).toBeNull()

    const frame = container.querySelector('iframe')
    await post({ __simPageBlocked: 'https://cdn.example' }, frameWindow())
    expect(container.querySelector('iframe')).toBe(frame)
    await post({ __simPageBlocked: '<b>Call us</b>' }, frameWindow())
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1)
    expect(container.textContent).not.toMatch(/cdn\.example|Call us/)

    await render('<p>page without other sites</p>')
    await act(async () => vi.advanceTimersByTime(1_000))
    expect(container.querySelector('[role="status"]')).toBeNull()
  })

  it('shows a saved page with an invalid header as read-only source with the reason', async () => {
    const source = '---\nlayout: docs\n---\n# Body'
    await render(source, true)
    expect(container.querySelector('iframe')).not.toBeNull()
    expect(container.textContent).not.toContain('title')

    await render(source)
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.querySelector('[role="status"]')?.textContent).toContain('"title"')
    const editor = container.querySelector('textarea')
    expect(editor?.value).toBe(source)
    expect(editor?.readOnly).toBe(true)
  })
})
