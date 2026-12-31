/**
 * @vitest-environment jsdom
 *
 * A document the root layout never ran on (a bare 404 or `global-error` shell) carries no
 * deployment-shape projection, so the browser decides Chat from the page's hostname.
 */

import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/lib/core/config/env')
vi.unmock('@/lib/core/config/env-flags')

describe('Chat on a document without the deployment shape', () => {
  it('stays hidden on a self-hosted hostname', async () => {
    const { isChatEnabled } = await import('@/lib/core/config/env-flags')
    expect(window.location.hostname).toBe('localhost')
    expect(isChatEnabled).toBe(false)
  })
})
