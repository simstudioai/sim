import { afterEach, describe, expect, it, vi } from 'vitest'

const { mockConfirm } = vi.hoisted(() => ({ mockConfirm: vi.fn() }))

vi.mock('../prompter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../prompter')>()
  return { ...actual, confirm: mockConfirm }
})

import { newInstallPublishing } from './compose'

describe('the ports a new Compose install publishes', () => {
  afterEach(() => vi.resetAllMocks())

  it('keeps a localhost install off the network without asking', async () => {
    await expect(newInstallPublishing('http://localhost:3000')).resolves.toEqual({
      SIM_APP_PUBLISH: '127.0.0.1:3000',
      SIM_REALTIME_PUBLISH: '127.0.0.1:3002',
    })
    expect(mockConfirm).not.toHaveBeenCalled()
  })

  it('binds an IPv6 loopback URL to the IPv6 loopback address', async () => {
    await expect(newInstallPublishing('http://[::1]:3000')).resolves.toEqual({
      SIM_APP_PUBLISH: '[::1]:3000',
      SIM_REALTIME_PUBLISH: '[::1]:3002',
    })
  })

  it('keeps a publish address exported in the shell, which Compose reads first', async () => {
    vi.stubEnv('SIM_APP_PUBLISH', '192.168.1.5:3000')
    mockConfirm.mockResolvedValue(false)

    await expect(newInstallPublishing('https://sim.example.com')).resolves.toEqual({
      SIM_APP_PUBLISH: '192.168.1.5:3000',
    })
    await expect(newInstallPublishing('http://localhost:3000')).resolves.toEqual({
      SIM_APP_PUBLISH: '192.168.1.5:3000',
      SIM_REALTIME_PUBLISH: '127.0.0.1:3002',
    })
  })

  it('publishes on loopback only for a reverse proxy on this host', async () => {
    mockConfirm.mockResolvedValue(true)

    await expect(newInstallPublishing('https://sim.example.com')).resolves.toEqual({
      SIM_APP_PUBLISH: '127.0.0.1:3000',
      SIM_REALTIME_PUBLISH: '127.0.0.1:3002',
    })
  })

  it('keeps the ports public when no proxy runs here, and writes no sign-up limit', async () => {
    mockConfirm.mockResolvedValue(false)

    await expect(newInstallPublishing('https://sim.example.com')).resolves.toEqual({})
  })
})
