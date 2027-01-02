import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BrowserKnownSessionRegistry } from '@/main/browser-agent/known-sessions'
import { createConfigStore } from '@/main/config'

function registry(now: () => number) {
  const path = join(mkdtempSync(join(tmpdir(), 'sim-known-sessions-')), 'settings.json')
  return new BrowserKnownSessionRegistry(createConfigStore(path, {}), now)
}

describe('recentSites', () => {
  it('keeps a plain-HTTP site on http and its port, so Home reopens the address that worked', () => {
    let now = Date.parse('2026-12-01T00:00:00.000Z')
    const sites = registry(() => now)
    sites.noteTopLevelNavigation('http://intranet.example:8080/wiki')
    sites.noteTopLevelNavigation('https://secure.example/')
    expect(sites.recentSites().sites).toEqual([
      { hostname: 'secure.example', lastVisitedAt: '2026-12-01T00:00:00.000Z' },
      {
        hostname: 'intranet.example',
        lastVisitedAt: '2026-12-01T00:00:00.000Z',
        insecure: true,
        port: 8080,
      },
    ])
    now += 60_000
    sites.noteTopLevelNavigation('https://intranet.example/')
    expect(sites.recentSites().sites[0]).toEqual({
      hostname: 'intranet.example',
      lastVisitedAt: '2026-12-01T00:01:00.000Z',
    })
  })
})
