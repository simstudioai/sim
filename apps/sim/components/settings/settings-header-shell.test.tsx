/**
 * @vitest-environment jsdom
 *
 * The shell renders header actions in ranked order but routes every handler
 * through `configRef.current.actions[index]` to dodge stale closures. Those two
 * facts fight each other: if the reordered render ever renumbered the indices,
 * clicking Delete would invoke Save. These tests pin the pairing at the render
 * level, which the pure-function tests cannot reach.
 */
import { act } from 'react'
import { Trash } from '@sim/emcn/icons'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function renderHeader(actions: SettingsAction[]) {
  act(() => {
    root.render(
      <SettingsHeaderProvider>
        <SettingsHeaderShell>
          <SettingsPanel back={{ onSelect: vi.fn() }} title='Thing' actions={actions}>
            <div />
          </SettingsPanel>
        </SettingsHeaderShell>
      </SettingsHeaderProvider>
    )
  })
}

/** Header chips in rendered (left→right) order. */
function chipLabels(): string[] {
  return [...container.querySelectorAll('header button, div button')]
    .map((node) => node.textContent?.trim() ?? '')
    .filter(Boolean)
}

function clickChip(label: string) {
  const chip = [...container.querySelectorAll('button')].find(
    (node) => node.textContent?.trim() === label
  )
  if (!chip) throw new Error(`no chip labelled "${label}" (have: ${chipLabels().join(', ')})`)
  act(() => {
    chip.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

describe('SettingsHeaderShell action routing', () => {
  it('invokes the action that was clicked, not the one at that render position', () => {
    const onSave = vi.fn()
    const onDiscard = vi.fn()
    const onDelete = vi.fn()

    renderHeader([
      { label: 'Delete', icon: Trash, destructive: true, onSelect: onDelete },
      ...saveDiscardActions({ dirty: true, saving: false, onSave, onDiscard }),
    ])

    // Delete renders last (destructive goes after Save) but lives at source index 0.
    clickChip('Delete')
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onSave).not.toHaveBeenCalled()
    expect(onDiscard).not.toHaveBeenCalled()

    clickChip('Save')
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  it('stays correctly bound when a conditional action shifts every index', () => {
    // Sandboxes: Discard only exists while dirty, so Save moves 2 -> 1.
    const onSave = vi.fn()
    const onDelete = vi.fn()

    renderHeader([
      { label: 'Delete', icon: Trash, destructive: true, onSelect: onDelete },
      ...saveDiscardActions({ dirty: false, saving: false, onSave, onDiscard: vi.fn() }),
    ])

    clickChip('Delete')

    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onSave).not.toHaveBeenCalled()
  })
})
