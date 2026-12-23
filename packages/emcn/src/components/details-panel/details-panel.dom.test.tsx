/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { noop } from '@sim/utils/helpers'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DetailsPanel } from './details-panel'

let root: Root
let container: HTMLDivElement

const resize = {
  label: 'Resize panel',
  value: 400,
  min: 300,
  max: 800,
  onStep: noop,
  onPointerDown: noop,
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('DetailsPanel', () => {
  it('names only the open panel when a closed one is mounted beside it', () => {
    act(() =>
      root.render(
        <>
          <DetailsPanel open width={400} resize={resize} aria-label='Log details sidebar'>
            open
          </DetailsPanel>
          <DetailsPanel open={false} width={400} resize={resize} aria-label='Log details sidebar' />
        </>
      )
    )
    expect(container.querySelectorAll('[aria-label="Log details sidebar"]')).toHaveLength(1)
  })
})
