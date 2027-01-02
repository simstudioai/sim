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
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('PositionedMenu focus on close', () => {
  it('returns focus to the row it was opened from, not the page body', async () => {
    act(() => root.render(<Harness />))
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

function RightClickHarness({ onCopy, onRename }: { onCopy: () => void; onRename: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type='button'
        onContextMenu={(event) => {
          event.preventDefault()
          setOpen(true)
        }}
      >
        Source
      </button>
      <PositionedMenu
        open={open}
        position={{ x: 10, y: 10 }}
        onClose={() => setOpen(false)}
        actions={[
          { label: 'Copy link', icon: Bell, onSelect: onCopy },
          { label: 'Rename', icon: Bell, onSelect: onRename },
        ]}
      />
    </>
  )
}

const dispatchPointer = (target: Element, type: 'pointerdown' | 'pointerup') =>
  act(() => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }))
  })

describe('PositionedMenu opened by a press', () => {
  it('ignores the release of the right-click that opened it, then selects on a later release', async () => {
    const onCopy = vi.fn()
    const onRename = vi.fn()
    act(() => root.render(<RightClickHarness onCopy={onCopy} onRename={onRename} />))
    const source = container.querySelector('button') as HTMLButtonElement
    dispatchPointer(source, 'pointerdown')
    act(() => {
      source.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    await act(async () => {
      await sleep(0)
    })
    const [copyLink, rename] = Array.from(document.querySelectorAll('[role="menuitem"]'))

    dispatchPointer(copyLink, 'pointerup')
    expect(onCopy).not.toHaveBeenCalled()
    expect(document.querySelector('[role="menu"]')).not.toBeNull()

    dispatchPointer(copyLink, 'pointerdown')
    dispatchPointer(rename, 'pointerup')
    expect(onRename).toHaveBeenCalledTimes(1)
  })
})
