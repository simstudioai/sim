/**
 * @vitest-environment jsdom
 *
 * Settings' cookie switches, which commit on every toggle. Failure modes: a second toggle starting
 * while the first save is in flight, where each save sends the whole selection and the older one
 * can land last and undo the newer choice; and a failed save leaving the switch showing a choice
 * that was never stored, with no error shown, or the switches locked for good.
 */
import { act } from 'react'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { manager, toastError } = vi.hoisted(() => ({
  manager: {
    consents: { necessary: true, measurement: false },
    selectedConsents: {},
    getDisplayedConsents: () => [],
    setSelectedConsent: vi.fn(),
    saveConsents: vi.fn(),
  },
  toastError: vi.fn(),
}))

vi.mock('@c15t/nextjs/headless', () => ({
  useConsentManager: () => manager,
  useHeadlessConsentUI: vi.fn(),
}))
vi.mock('@/lib/toast/sink', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/toast/sink')>()
  return { ...original, toast: { ...original.toast, error: toastError } }
})

import { useCookieCategories } from '@/lib/consent/choices'

let container: HTMLDivElement
let root: Root
let cookies: ReturnType<typeof useCookieCategories>

function Probe() {
  cookies = useCookieCategories()
  return null
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  root = createRoot(container)
  manager.saveConsents.mockReset()
  act(() => root.render(<Probe />))
})

afterEach(() => {
  act(() => root.unmount())
})

describe('useCookieCategories', () => {
  it('locks the switches until the save settles', async () => {
    const save = createDeferred<void>()
    manager.saveConsents.mockReturnValue(save.promise)

    let pending: Promise<void> = Promise.resolve()
    act(() => {
      pending = cookies.commit('measurement', true)
    })
    expect(cookies.saving).toBe(true)

    await act(async () => {
      save.resolve()
      await pending
    })
    expect(cookies.saving).toBe(false)
  })

  it('puts the switch back, reports the failure and unlocks when the save fails', async () => {
    manager.saveConsents.mockRejectedValue(new Error('Network down'))

    await act(() => cookies.commit('measurement', true))

    expect(manager.setSelectedConsent).toHaveBeenLastCalledWith('measurement', false)
    expect(toastError).toHaveBeenCalledWith('Network down')
    expect(cookies.saving).toBe(false)
  })
})
