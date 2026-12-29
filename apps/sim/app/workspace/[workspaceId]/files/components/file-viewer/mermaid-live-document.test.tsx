/** @vitest-environment jsdom */

import { act } from 'react'
import mermaid from 'mermaid'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { MermaidDiagram } from '@/app/workspace/[workspaceId]/files/components/file-viewer/mermaid-diagram'

vi.mock('@/app/workspace/[workspaceId]/files/components/file-viewer/mermaid-theme', () => ({
  mermaidWorkflowCss: () => '',
  readMermaidThemeVariables: () => ({}),
}))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

/** Mermaid measures text with this, and jsdom has no SVG layout: drawing fails without it. */
function stubTextMeasurement() {
  Object.assign(SVGElement.prototype, {
    getBBox: () => ({ x: 0, y: 0, width: 100, height: 20 }),
  })
}

afterEach(() => {
  Reflect.deleteProperty(SVGElement.prototype, 'getBBox')
})

/**
 * Mermaid draws in the live document and sanitizes only the SVG it returns, so the handler has to
 * be looked for among the nodes added while it draws.
 */
it('never puts an event handler from an event model into the document', async () => {
  stubTextMeasurement()
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' })
  const added: Node[] = []
  const observer = new MutationObserver((records) => {
    added.push(...records.flatMap((record) => [...record.addedNodes]))
  })
  observer.observe(document.body, { childList: true, subtree: true })
  const { svg } = await mermaid.render(
    'diagram',
    'eventmodeling\n\ntf 01 evt Start `html`{ <a title="/onclick=run()">details</a>  }'
  )
  observer.disconnect()
  const attributes = added
    .filter((node) => node instanceof Element)
    .flatMap((element) => [element, ...element.querySelectorAll('*')])
    .flatMap((element) => element.getAttributeNames())
  expect(svg).toContain('details')
  expect(attributes.filter((name) => name.startsWith('on'))).toEqual([])
})

it('leaves nothing in the document when a diagram fails to draw', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  await act(async () => root.render(<MermaidDiagram definition={'flowchart LR\n  A --> B'} />))
  await vi.waitFor(() =>
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('getBBox')
  )
  expect(document.body.innerHTML).toBe('')
  await act(async () => root.unmount())
})
