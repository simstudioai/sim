/** @vitest-environment jsdom */

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MermaidDiagram } from '@/app/workspace/[workspaceId]/files/components/file-viewer/mermaid-diagram'

const { parse } = vi.hoisted(() => ({ parse: vi.fn() }))

vi.mock('mermaid', () => ({ default: { initialize: () => {}, parse } }))
vi.mock('@/app/workspace/[workspaceId]/files/components/file-viewer/mermaid-theme', () => ({
  mermaidWorkflowCss: () => '',
  readMermaidThemeVariables: () => ({}),
}))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

it('shows why a definition was refused, without repeating a long definition back', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const definition = `unknown ${'x'.repeat(5_000)}`
  parse.mockRejectedValue(new Error(`No diagram type detected for text: ${definition}`))
  await act(async () => root.render(<MermaidDiagram definition={definition} />))
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull())
  const message = container.querySelector('[role="alert"]')?.textContent ?? ''
  expect(message).toContain('No diagram type detected')
  expect(message.length).toBeLessThan(600)
  expect(container.querySelector('code')?.textContent).toBe(definition)
  await act(async () => root.unmount())
})
