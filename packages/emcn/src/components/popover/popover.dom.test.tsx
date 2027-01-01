/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { sleep } from '@sim/utils/helpers'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Bell } from '../../icons'
import { RowActionsMenu } from '../dropdown-menu/actions'
import { RowActions, rowActionsGroupClass } from '../row-actions/row-actions'
import { Popover, PopoverContent, PopoverItem, PopoverTrigger } from './popover'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.replaceChildren()
})

/** A list where `Selected` is the current choice and `Drafts` carries a row `⋯`. */
function ViewList() {
  return (
    <Popover open>
      <PopoverTrigger>Views</PopoverTrigger>
      <PopoverContent>
        <PopoverItem role='menuitemradio' aria-checked>
          Selected
        </PopoverItem>
        <div className={rowActionsGroupClass}>
          <PopoverItem role='menuitemradio' aria-checked={false}>
            Drafts
          </PopoverItem>
          <RowActions>
            <RowActionsMenu
              label='Actions for Drafts'
              actions={[{ label: 'Rename', icon: Bell, onSelect: () => {} }]}
            />
          </RowActions>
        </div>
      </PopoverContent>
    </Popover>
  )
}

async function press(key: string) {
  const target = document.activeElement ?? document.body
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await sleep(0)
  })
}

function item(label: string) {
  const found = Array.from(document.querySelectorAll('[role^="menuitem"]')).find(
    (el) => el.textContent === label
  )
  if (!found) throw new Error(`No ${label} item`)
  return found
}

async function openList() {
  await act(async () => {
    root.render(<ViewList />)
    await sleep(0)
  })
  const trigger = container.querySelector('button')
  if (!trigger) throw new Error('Trigger did not render')
  act(() => trigger.focus())
}

describe('Popover keyboard highlight', () => {
  it('marks the arrowed item, not the checked one, so the keys show where they are', async () => {
    await openList()
    await press('ArrowDown')
    await press('ArrowDown')

    expect(item('Drafts').hasAttribute('data-keyboard-highlighted')).toBe(true)
    expect(item('Selected').hasAttribute('data-keyboard-highlighted')).toBe(false)
  })

  it("opens the highlighted row's ⋯ on ArrowRight, and ArrowLeft hands the keys back", async () => {
    await openList()
    await press('ArrowDown')
    await press('ArrowDown')
    await press('ArrowRight')

    const menu = document.querySelector('[role="menu"]')
    expect(menu?.textContent).toContain('Rename')

    await press('ArrowLeft')
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(item('Drafts').hasAttribute('data-keyboard-highlighted')).toBe(true)
    expect(document.activeElement?.textContent).toBe('Views')
  })
})
