import { afterEach, describe, expect, it, vi } from 'vitest'
import { CREDENTIAL_DRAFT_TTL_MS } from '@/lib/credentials/draft-constants'
import {
  createBambooHRAccountId,
  getBambooHROrigin,
  normalizeBambooHRCompanyDomain,
  parseBambooHRAccountId,
} from '@/lib/oauth/bamboohr'
import { createBambooHROAuthState, parseBambooHROAuthState } from '@/lib/oauth/bamboohr-state'

afterEach(() => {
  vi.useRealTimers()
})

describe('BambooHR company domain', () => {
  it.each(['acme', ' ACME ', 'acme.bamboohr.com', 'https://acme.bamboohr.com/home/?x=1'])(
    'accepts %j as the customer account',
    (typed) => {
      expect(normalizeBambooHRCompanyDomain(typed)).toBe('acme')
    }
  )

  it.each([
    'evil.com',
    'evil.com/.bamboohr.com',
    'evil.com#.bamboohr.com',
    'evil.com?.bamboohr.com',
    'evil.com\\.bamboohr.com',
    'user@evil',
    'acme:8443',
    'acme.bamboohr.com:8443',
    'acme.bamboohr.com.evil.com',
    'a.b',
    '-acme',
    '',
    '.bamboohr.com',
    `${'a'.repeat(64)}`,
  ])('refuses %j, which could steer the request to another host', (typed) => {
    expect(normalizeBambooHRCompanyDomain(typed)).toBeNull()
  })

  it.each(['help', 'documentation.bamboohr.com', 'https://status.bamboohr.com'])(
    'refuses %j, a vendor-run site that must never receive our client secret',
    (typed) => {
      expect(normalizeBambooHRCompanyDomain(typed)).toBeNull()
    }
  )

  it('never builds an origin from a stored value that is not a company domain', () => {
    expect(() => getBambooHROrigin('evil.com/')).toThrow()
    expect(() => parseBambooHRAccountId('bamboohr:v1:evil.com/:id')).toThrow(/Reconnect/)
    expect(() => parseBambooHRAccountId('acme')).toThrow(/Reconnect/)
    expect(parseBambooHRAccountId(createBambooHRAccountId('acme', 'id'))).toBe('acme')
  })
})

describe('BambooHR OAuth state', () => {
  const binding = { userId: 'user-1', companyDomain: 'acme', draftId: 'draft-1' }

  it('refuses a state whose company was changed after signing', () => {
    const [encoded, signature] = createBambooHROAuthState(binding).split('.')
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    const forged = Buffer.from(JSON.stringify({ ...payload, companyDomain: 'other' })).toString(
      'base64url'
    )
    expect(() =>
      parseBambooHROAuthState({ state: `${forged}.${signature}`, userId: 'user-1' })
    ).toThrow('signature')
  })

  it("refuses another user's state", () => {
    const state = createBambooHROAuthState(binding)
    expect(parseBambooHROAuthState({ state, userId: 'user-1' })).toMatchObject(binding)
    expect(() => parseBambooHROAuthState({ state, userId: 'user-2' })).toThrow('different user')
  })

  it('refuses a state older than its credential draft', () => {
    vi.useFakeTimers()
    const state = createBambooHROAuthState(binding)
    vi.advanceTimersByTime(CREDENTIAL_DRAFT_TTL_MS + 1)
    expect(() => parseBambooHROAuthState({ state, userId: 'user-1' })).toThrow('expired')
  })
})
