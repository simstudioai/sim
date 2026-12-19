import type {
  BrowserKnownSession,
  BrowserSessionEvidence,
  BrowserTabState,
} from '@sim/browser-protocol'
import type { BrowserCredentialMetadata, BrowserSiteInfo } from '@sim/desktop-bridge'
import { describe, expect, it } from 'vitest'
import {
  buildOmniboxSuggestions,
  hostFirstUrl,
  mergeSuggestionSources,
  rankSuggestions,
  SUGGESTION_TIER,
  type SuggestionTier,
  type UrlSuggestion,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/url-suggestions'

const IMPORTED_AT = '2026-02-01T00:00:00.000Z'

function session(
  hostname: string,
  lastObservedAt = '2026-01-01T00:00:00.000Z',
  evidence: BrowserSessionEvidence = 'cookies'
): BrowserKnownSession {
  return { hostname, evidence, lastObservedAt }
}

function credential(
  origin: string,
  overrides: Partial<BrowserCredentialMetadata> = {}
): BrowserCredentialMetadata {
  return {
    id: origin,
    origin,
    username: 'ada',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    source: 'chrome',
    ...overrides,
  } as BrowserCredentialMetadata
}

function site(hostname: string, overrides: Partial<BrowserSiteInfo> = {}): BrowserSiteInfo {
  return { hostname, importedAt: IMPORTED_AT, ...overrides }
}

function suggestion(
  hostname: string,
  lastSeenAt: number,
  name?: string,
  tier: SuggestionTier = SUGGESTION_TIER.ACCOUNT,
  visits?: number
): UrlSuggestion {
  return { hostname, url: `https://${hostname}`, lastSeenAt, name, tier, visits }
}

function tab(tabId: string, url: string, title: string, active = false): BrowserTabState {
  return { tabId, url, title, loading: false, active }
}

const hostnames = (results: UrlSuggestion[]) => results.map((result) => result.hostname)

describe('mergeSuggestionSources', () => {
  it('does not suggest a host known only from a saved credential', () => {
    expect(mergeSuggestionSources([], [credential('https://saved-only.com')])).toEqual([])
  })

  it('ignores a credential whose origin cannot be parsed', () => {
    const merged = mergeSuggestionSources([], [credential('not a url')])

    expect(merged).toEqual([])
  })

  it('survives an unparseable timestamp rather than ranking on NaN', () => {
    const merged = mergeSuggestionSources([session('github.com', 'whenever')], [])

    expect(merged[0].lastSeenAt).toBe(0)
  })
})

describe('mergeSuggestionSources with an imported directory', () => {
  it('does not offer an imported host without positive visit evidence', () => {
    expect(
      mergeSuggestionSources(
        [],
        [],
        [site('cookie-only.com'), site('zero-visits.com', { visits: 0 })]
      )
    ).toEqual([])
  })
})

describe('rankSuggestions', () => {
  it('keeps a host with an account above an imported one that looks newer', () => {
    const mixed = [
      suggestion('imported.com', 900, undefined, SUGGESTION_TIER.IMPORTED, 5000),
      suggestion('account.com', 100),
    ]

    expect(hostnames(rankSuggestions(mixed, ''))).toEqual(['account.com', 'imported.com'])
  })
})

describe('buildOmniboxSuggestions', () => {
  it('does not send URL-looking input through search completions', () => {
    const results = buildOmniboxSuggestions('github.com', {
      sites: [suggestion('github.com', 100)],
      searchCompletions: ['github.com login'],
    })

    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ kind: 'site', hostname: 'github.com' })
  })

  it('keeps an empty omnibox local-only', () => {
    const results = buildOmniboxSuggestions('', {
      sites: [suggestion('github.com', 100)],
      tabs: [tab('2', 'https://github.com/', 'GitHub')],
      searchCompletions: ['ignored remote completion'],
    })

    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ kind: 'site', hostname: 'github.com' })
  })

  it('leads with a known site that completes a dotless prefix, keeping the search row', () => {
    const results = buildOmniboxSuggestions('git', {
      sites: [
        suggestion('gitlab.com', 100, undefined, SUGGESTION_TIER.ACTIVE),
        suggestion('www.github.com', 50),
      ],
    })

    expect(results[0]).toMatchObject({
      kind: 'site',
      hostname: 'www.github.com',
      inlineCompletion: 'hub.com',
    })
    expect(results.filter((row) => row.kind === 'search')).toHaveLength(1)
    expect(results.filter((row) => row.kind === 'site')).toHaveLength(2)
  })

  it('lets the typed search lead once the inline completion was deleted', () => {
    const results = buildOmniboxSuggestions('git', {
      sites: [suggestion('github.com', 100)],
      inlineAutocomplete: false,
    })

    expect(results[0]).toMatchObject({ kind: 'search', query: 'git' })
    expect(results[1]).not.toHaveProperty('inlineCompletion')
  })

  it('does not complete text that is no longer a bare host prefix', () => {
    for (const typed of ['git ', 'github.com/', 'https://git']) {
      const results = buildOmniboxSuggestions(typed, { sites: [suggestion('github.com', 100)] })
      expect(results.some((row) => row.kind === 'site' && row.inlineCompletion !== undefined)).toBe(
        false
      )
    }
  })

  it('offers matching open tabs ahead of sites, never the active or a blank one', () => {
    const results = buildOmniboxSuggestions('docs', {
      sites: [suggestion('docs.example.com', 100)],
      tabs: [
        tab('1', 'https://docs.sim.ai/start', 'Docs', true),
        tab('2', 'about:blank', 'docs draft'),
        tab('3', 'https://docs.github.com/en', 'GitHub Docs'),
      ],
      inlineAutocomplete: false,
    })

    expect(results.map((row) => row.kind)).toEqual(['search', 'tab', 'site'])
    expect(results[1]).toMatchObject({ tabId: '3', hostname: 'docs.github.com' })
  })
})

describe('hostFirstUrl', () => {
  it('splits a web address into its readable host and the rest', () => {
    expect(hostFirstUrl('https://www.github.com/sim/pulls?q=1#top')).toEqual({
      host: 'github.com',
      rest: '/sim/pulls?q=1#top',
    })
    expect(hostFirstUrl('http://localhost:3000/')).toEqual({
      host: 'http://localhost:3000',
      rest: '',
    })
  })

  it('leaves anything that is not a web address alone', () => {
    expect(hostFirstUrl('about:blank')).toBeNull()
    expect(hostFirstUrl('not a url')).toBeNull()
  })
})
