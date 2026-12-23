/** @vitest-environment jsdom */

import { act, useState } from 'react'
import { NuqsAdapter } from 'nuqs/adapters/react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useSettingsBrowserNavigation } from '@/components/settings/use-settings-browser-navigation'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

/** A settings list whose record detail holds a draft and leaves through the guarded header Back. */
function Section() {
  useSettingsBrowserNavigation()
  const subview = useSettingsSubview({ idParam: 'recordId' })
  const [draft, setDraft] = useState('')
  const guard = useSettingsUnsavedGuard({
    isDirty: draft.length > 0,
    onDiscard: () => setDraft(''),
  })
  if (!subview.id) return <button onClick={() => subview.open('a')}>Open</button>
  return (
    <>
      <input aria-label='Draft' value={draft} onChange={(event) => setDraft(event.target.value)} />
      <button onClick={() => guard.guardBack(subview.close)}>Back</button>
    </>
  )
}

/**
 * Every native traversal's delta, recorded below the guard (it captures `go` when it installs).
 * jsdom resolves queued `go` calls against the entry current when the first one runs, where a
 * browser runs them one after another, so a second `go(-1)` shows only as a second call here.
 */
const nativeTraversals: (number | undefined)[] = []
const nativeGo = History.prototype.go
History.prototype.go = function go(delta?: number) {
  nativeTraversals.push(delta)
  nativeGo.call(this, delta)
}

let root: Root
let container: HTMLDivElement
let prompts: number
let unsubscribe: () => void

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100)
  })
}

function click(label: string) {
  const button = [...container.querySelectorAll('button')].find((b) => b.textContent === label)
  if (!button) throw new Error(`Missing ${label}`)
  act(() => button.click())
}

function type(value: string) {
  const field = container.querySelector<HTMLInputElement>('input[aria-label="Draft"]')
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!field || !setter) throw new Error('Missing draft input')
  act(() => {
    setter.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function mount(path: string) {
  window.history.replaceState(null, '', '/prior')
  window.history.pushState(null, '', path)
  act(() =>
    root.render(
      <NuqsAdapter>
        <Section />
      </NuqsAdapter>
    )
  )
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useSettingsDirtyStore.getState().reset()
  prompts = 0
  unsubscribe = useSettingsDirtyStore.subscribe((state, previous) => {
    if (state.pendingLeave && !previous.pendingLeave) prompts++
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  act(() => root.unmount())
  await settle()
  unsubscribe()
  container.remove()
  vi.useRealTimers()
})

it('Back from an opened record with a draft asks once and leaves no second list entry', async () => {
  await mount('/settings/tools')
  click('Open')
  await settle()
  expect(window.location.search).toBe('?recordId=a')
  type('authored')

  click('Back')
  expect(prompts).toBe(1)
  act(() => useSettingsDirtyStore.getState().confirmLeave())
  await settle()
  expect(prompts).toBe(1)
  expect(useSettingsDirtyStore.getState().pendingLeave).toBeNull()
  expect(window.location.pathname + window.location.search).toBe('/settings/tools')
  expect(container.textContent).toBe('Open')

  window.history.back()
  await settle()
  expect(window.location.pathname).toBe('/prior')
})

it('Back from a deep-linked record replaces it, since the entry behind is another page', async () => {
  await mount('/settings/tools?recordId=a')
  const entries = window.history.length
  click('Back')
  await settle()
  expect(prompts).toBe(0)
  expect(window.location.pathname + window.location.search).toBe('/settings/tools')
  expect(window.history.length).toBe(entries)

  window.history.back()
  await settle()
  expect(window.location.pathname).toBe('/prior')
})

it('a double-clicked Back steps back once, to the list, not out of settings', async () => {
  await mount('/settings/tools')
  click('Open')
  await settle()

  nativeTraversals.length = 0
  click('Back')
  click('Back')
  await settle()
  expect(nativeTraversals).toEqual([-1])
  expect(window.location.pathname + window.location.search).toBe('/settings/tools')
  expect(container.textContent).toBe('Open')
})
