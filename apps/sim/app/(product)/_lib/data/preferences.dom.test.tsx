/**
 * @vitest-environment jsdom
 *
 * The telemetry switch in Settings. Failure modes: collection keeps running while an opt-out is
 * still saving, so a save that fails or never lands leaves it on; a failed save leaving the
 * browser's preference withdrawn or changed instead of where it was, with no error shown; and a
 * second toggle starting while the first save is in flight, racing it; and a toggle saving over
 * an organization that turned telemetry off.
 */
import { act } from 'react'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { settings, update, toastError } = vi.hoisted(() => ({
  settings: {
    data: { telemetryEnabled: true, telemetryManagedByOrganization: false } as
      | { telemetryEnabled: boolean; telemetryManagedByOrganization: boolean }
      | undefined,
  },
  update: { isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() },
  toastError: vi.fn(),
}))

vi.mock('@/hooks/queries/general-settings', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useGeneralSettings: () => settings,
  useUpdateGeneralSetting: () => update,
}))
vi.mock('@/lib/toast/sink', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/toast/sink')>()
  return { ...original, toast: { ...original.toast, error: toastError } }
})

import {
  getBrowserTelemetryPreference,
  setBrowserTelemetryPreference,
} from '@/lib/telemetry/browser-preference'
import { useTelemetrySetting } from '@/app/(product)/_lib/data/preferences'

let container: HTMLDivElement
let root: Root
let telemetry: ReturnType<typeof useTelemetrySetting>

function Probe() {
  telemetry = useTelemetrySetting()
  return null
}

function render() {
  act(() => root.render(<Probe />))
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  root = createRoot(container)
  settings.data = { telemetryEnabled: true, telemetryManagedByOrganization: false }
  update.isPending = false
  update.mutateAsync.mockReset()
  setBrowserTelemetryPreference(true)
})

afterEach(() => {
  act(() => root.unmount())
  localStorage.clear()
})

describe('useTelemetrySetting', () => {
  it('stops browser collection before the opt-out is saved', async () => {
    const save = createDeferred<void>()
    update.mutateAsync.mockReturnValue(save.promise)
    render()

    let pending: Promise<void> = Promise.resolve()
    act(() => {
      pending = telemetry.set(false)
    })
    expect(getBrowserTelemetryPreference()).toBe(false)
    expect(update.mutateAsync).toHaveBeenCalledWith({ key: 'telemetryEnabled', value: false })

    await act(async () => {
      save.resolve()
      await pending
    })
    expect(getBrowserTelemetryPreference()).toBe(false)
  })

  it('puts the previous preference back and reports a failed save', async () => {
    update.mutateAsync.mockRejectedValue(new Error('Unable to save'))
    render()

    await act(() => telemetry.set(false))

    expect(getBrowserTelemetryPreference()).toBe(true)
    expect(toastError).toHaveBeenCalledWith('Unable to save')
  })

  it('locks the switch while a save is in flight and ignores another toggle', async () => {
    update.isPending = true
    render()

    expect(telemetry.disabled).toBe(true)
    await act(() => telemetry.set(false))
    expect(update.mutateAsync).not.toHaveBeenCalled()
    expect(getBrowserTelemetryPreference()).toBe(true)
  })

  it('locks the switch and saves nothing when the organization turned telemetry off', async () => {
    settings.data = { telemetryEnabled: false, telemetryManagedByOrganization: true }
    render()

    expect(telemetry.disabled).toBe(true)
    await act(() => telemetry.set(true))
    expect(update.mutateAsync).not.toHaveBeenCalled()
  })
})
