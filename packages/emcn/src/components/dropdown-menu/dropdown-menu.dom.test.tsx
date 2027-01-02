/**
 * @vitest-environment jsdom
 */
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SearchField } from '../search-field/search-field'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from './dropdown-menu'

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

/** A menu with a search field whose query the field clears on Escape. */
function SearchMenu({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const [query, setQuery] = useState('north')
  return (
    <DropdownMenu open onOpenChange={onOpenChange}>
      <DropdownMenuTrigger>Workspaces</DropdownMenuTrigger>
      <DropdownMenuContent>
        <SearchField placeholder='Search workspaces…' value={query} onChange={setQuery} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

describe('Escape in a menu search field', () => {
  it('clears a typed query instead of closing the menu, then closes on the next Escape', () => {
    const onOpenChange = vi.fn()
    act(() => root.render(<SearchMenu onOpenChange={onOpenChange} />))
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Search workspaces"]')
    if (!field) throw new Error('Search field did not render')
    act(() => field.focus())

    act(() => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    })
    expect(field.value).toBe('')
    expect(onOpenChange).not.toHaveBeenCalled()

    act(() => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
