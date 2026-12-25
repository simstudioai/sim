/**
 * @vitest-environment jsdom
 *
 * A resource row opens from the keyboard: it takes focus, and Enter on it does what a click does,
 * while Enter inside one of its controls stays with that control. Shift+F10 opens its menu, since
 * macOS has no key that raises `contextmenu` and its ⋯ shows only at touch widths.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'

const columns = [{ id: 'name', header: 'Name' }]
const rows = [{ id: 'a', cells: { name: { label: 'a.md' } } }]

describe('Resource.Table row keyboard', () => {
  let root: Root
  let container: HTMLDivElement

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

  function pressEnter(target: Element) {
    act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
  }

  it('opens the focused row on Enter', () => {
    const onRowClick = vi.fn()
    act(() => root.render(<Resource.Table columns={columns} rows={rows} onRowClick={onRowClick} />))
    const row = container.querySelector<HTMLElement>('[data-row-id="a"]')
    expect(row?.tabIndex).toBe(0)

    row?.focus()
    expect(document.activeElement).toBe(row)
    if (row) pressEnter(row)

    expect(onRowClick).toHaveBeenCalledWith('a')
  })

  it('leaves Enter inside the row to the control that has focus', () => {
    const onRowClick = vi.fn()
    act(() =>
      root.render(
        <Resource.Table
          columns={columns}
          rows={rows}
          onRowClick={onRowClick}
          selectable={{
            selectedIds: new Set(),
            onSelectRow: () => {},
            onSelectAll: () => {},
            isAllSelected: false,
          }}
        />
      )
    )
    const checkbox = container.querySelector('[data-row-id="a"] button')
    expect(checkbox).not.toBeNull()
    if (checkbox) pressEnter(checkbox)

    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('opens the row menu on Shift+F10, where no key raises a context menu', () => {
    const onRowContextMenu = vi.fn()
    act(() =>
      root.render(
        <Resource.Table
          columns={columns}
          rows={rows}
          onRowClick={() => {}}
          onRowContextMenu={onRowContextMenu}
        />
      )
    )
    const row = container.querySelector<HTMLElement>('[data-row-id="a"]')
    act(() => {
      row?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true })
      )
    })

    expect(onRowContextMenu).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'contextmenu' }),
      'a'
    )
  })
})
