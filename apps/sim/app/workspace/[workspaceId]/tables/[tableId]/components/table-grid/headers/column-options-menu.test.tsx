/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { sleep } from '@sim/utils/helpers'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ColumnOptionsMenu } from '@/app/workspace/[workspaceId]/tables/[tableId]/components/table-grid/headers/workflow-group-meta-cell'
import type { DisplayColumn } from '@/app/workspace/[workspaceId]/tables/[tableId]/components/table-grid/types'

const COLUMN: DisplayColumn = {
  id: 'col-summary',
  name: 'summary',
  type: 'string',
  key: 'summary',
  groupSize: 2,
  groupStartColIndex: 0,
  headerLabel: 'Summary',
  isGroupStart: true,
}

const PAUSED = 'Reconnecting, editing is paused'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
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
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function renderPausedMenu() {
  const onDeleteColumn = vi.fn()
  const onPinToggle = vi.fn()
  act(() =>
    root.render(
      <ColumnOptionsMenu
        open
        onOpenChange={() => {}}
        position={{ x: 10, y: 10 }}
        column={COLUMN}
        deleteLabel='Hide column'
        onOpenConfig={() => {}}
        schemaLockedReason={PAUSED}
        deleteLockedReason={PAUSED}
        editPausedReason={PAUSED}
        onInsertLeft={() => {}}
        onInsertRight={() => {}}
        onDeleteColumn={onDeleteColumn}
        onPinToggle={onPinToggle}
      />
    )
  )
  await act(async () => {
    await sleep(0)
  })
  return { onDeleteColumn, onPinToggle }
}

function menuItem(label: string): HTMLElement {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) =>
    element.textContent?.includes(label)
  )
  if (!item) throw new Error(`No "${label}" menu item`)
  return item
}

describe('ColumnOptionsMenu while editing is paused', () => {
  it('keeps Hide column from firing, so a paused click never raises the admin-lock notice', async () => {
    const { onDeleteColumn } = await renderPausedMenu()
    const hide = menuItem('Hide column')
    expect(hide.getAttribute('aria-disabled')).toBe('true')
    act(() => hide.click())
    expect(onDeleteColumn).not.toHaveBeenCalled()
  })

  it('keeps Pin column from writing table metadata', async () => {
    const { onPinToggle } = await renderPausedMenu()
    const pin = menuItem('Pin column')
    expect(pin.getAttribute('aria-disabled')).toBe('true')
    act(() => pin.click())
    expect(onPinToggle).not.toHaveBeenCalled()
  })
})
