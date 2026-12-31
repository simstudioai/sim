/**
 * @vitest-environment node
 */
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, describe, expect, it } from 'vitest'
import { checkedDirectoryNextLink } from '@/lib/people/sync/provider-request'

describe('checkedDirectoryNextLink', () => {
  afterEach(resetEnvMock)

  it('pages an Okta directory even when the Microsoft cloud setting is mistyped', () => {
    setEnv({ MICROSOFT_CLOUD: 'gcc-high' })
    const endpoint = new URL('https://example.okta.com/api/v1/users?limit=200')
    expect(
      checkedDirectoryNextLink('https://example.okta.com/api/v1/users?after=abc', endpoint).href
    ).toBe('https://example.okta.com/api/v1/users?after=abc')
  })
})
