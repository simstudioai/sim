/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodeEditor } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/tool-input/components/code-editor/code-editor'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const MARKUP = '<img src=x onerror=alert(1)>'
const MARKUP_PARAMETER = `a${MARKUP}b`

describe('CodeEditor highlighting of stored code', () => {
  it.each([
    { source: 'an environment variable reference', code: `return {{${MARKUP}}}`, parameters: [] },
    {
      source: 'a schema parameter name',
      code: `return ${MARKUP_PARAMETER}`,
      parameters: [MARKUP_PARAMETER],
    },
    {
      source: 'a reference holding replacement patterns and entities',
      code: "return {{$& $' $$ &lt;}} + 1",
      parameters: [],
    },
  ])('renders $source as literal text', ({ code, parameters }) => {
    act(() =>
      root.render(
        <CodeEditor
          value={code}
          onChange={() => {}}
          language='javascript'
          schemaParameters={parameters.map((name) => ({
            name,
            type: 'string',
            description: '',
            required: false,
          }))}
        />
      )
    )

    const highlighted = container.querySelector('pre')
    expect(highlighted?.querySelector('img')).toBeNull()
    expect(highlighted?.textContent).toBe(code)
  })
})
