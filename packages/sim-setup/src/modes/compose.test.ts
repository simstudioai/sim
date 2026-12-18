import { afterEach, describe, expect, it, vi } from 'vitest'

const { mockSelect, mockText, mockConfirm } = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockText: vi.fn(),
  mockConfirm: vi.fn(),
}))

vi.mock('../prompter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../prompter')>()
  return { ...actual, select: mockSelect, text: mockText, confirm: mockConfirm }
})

import { promptPublicAccess } from './compose'

describe('a Compose install served at a public URL', () => {
  afterEach(() => vi.resetAllMocks())

  it('limits sign-up to the given domains and publishes on loopback for a local proxy', async () => {
    mockSelect.mockResolvedValue('domain')
    mockText.mockResolvedValue(' Example.com, corp.example.org ')
    mockConfirm.mockResolvedValue(true)

    await expect(promptPublicAccess(new Map(), 'https://sim.example.com')).resolves.toEqual({
      ALLOWED_LOGIN_DOMAINS: 'example.com,corp.example.org',
      SIM_APP_PUBLISH: '127.0.0.1:3000',
      SIM_REALTIME_PUBLISH: '127.0.0.1:3002',
    })
  })

  it('records open sign-up as a choice and keeps the ports public without a local proxy', async () => {
    mockSelect.mockResolvedValue('open')
    mockConfirm.mockResolvedValue(false)

    await expect(promptPublicAccess(new Map(), 'https://sim.example.com')).resolves.toEqual({
      REGISTRATION_MODE: 'open',
    })
  })

  it('asks nothing the .env already decides', async () => {
    const vars = new Map([
      ['REGISTRATION_MODE', 'closed'],
      ['SIM_APP_PUBLISH', '127.0.0.1:3000'],
    ])

    await expect(promptPublicAccess(vars, 'https://sim.example.com')).resolves.toEqual({})
    expect(mockSelect).not.toHaveBeenCalled()
    expect(mockConfirm).not.toHaveBeenCalled()
  })
})
