/**
 * @vitest-environment jsdom
 */
import { act, useState } from 'react'
import { sleep } from '@sim/utils/helpers'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Bell } from '../../icons'
import { PositionedMenu } from './positioned-menu'

let root: Root
let container: HTMLDivElement
let closeMenu: () => void = () => {}

function Harness() {
  const [open, setOpen] = useState(false)
  closeMenu = () => setOpen(false)
  return (
    <>
      <button type='button' onClick={() => setOpen(true)}>
        Workflow row
      </button>
      <PositionedMenu
        open={open}
        position={{ x: 10, y: 10 }}
        onClose={() => setOpen(false)}
        actions={[{ label: 'Duplicate', icon: Bell, onSelect: () => {} }]}
      />
    </>
  )
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<Harness />))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe('PositionedMenu focus on close', () => {
  it('returns focus to the row it was opened from, not the page body', async () => {
    const row = container.querySelector('button') as HTMLButtonElement
    row.focus()
    act(() => row.click())
    await act(async () => {
      await sleep(0)
    })
    expect(document.querySelector('[role="menu"]')).not.toBeNull()

    act(() => closeMenu())
    await act(async () => {
      await sleep(0)
    })

    expect(document.activeElement).toBe(row)
  })
})
