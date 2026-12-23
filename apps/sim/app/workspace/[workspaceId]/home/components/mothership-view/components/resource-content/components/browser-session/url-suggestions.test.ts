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
  initialOmniboxHighlight,
  mergeSuggestionSources,
  rankSuggestions,
  resolveUrlBarInput,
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

describe('initialOmniboxHighlight', () => {
  /** The rows shown for `typed`, and the one Enter opens before any arrow key (null: the text). */
  function enter(typed: string, sites: UrlSuggestion[], inlineAutocomplete = true) {
    const rows = buildOmniboxSuggestions(typed, { sites, inlineAutocomplete })
    const index = initialOmniboxHighlight(rows, typed, 'https://current.example/')
    return { rows, opens: index === null ? null : rows[index] }
  }

  it('opens the typed address, never a known site that only matches it', () => {
    const typedX = enter('x.com', [suggestion('netflix.com', 100)])
    expect(typedX.rows[0]).toMatchObject({ hostname: 'netflix.com' })
    expect(typedX.opens).toBeNull()

    // Backspace took the inline completion away, so Enter means exactly the shorter text.
    const shortened = enter('github.co', [suggestion('github.com', 100)], false)
    expect(shortened.rows[0]).toMatchObject({ hostname: 'github.com' })
    expect(shortened.opens).toBeNull()
  })

  it('opens the site completing the typed text inline, or the search for exactly that text', () => {
    expect(enter('git', [suggestion('github.com', 100)]).opens).toMatchObject({
      hostname: 'github.com',
      inlineCompletion: 'hub.com',
    })
    expect(enter('git', [suggestion('github.com', 100)], false).opens).toMatchObject({
      kind: 'search',
      query: 'git',
    })
  })

  it('starts a new tab on its first row and leaves an untouched page address literal', () => {
    const rows = buildOmniboxSuggestions('', { sites: [suggestion('github.com', 100)] })
    expect(initialOmniboxHighlight(rows, '', 'about:blank')).toBe(0)
    expect(initialOmniboxHighlight(rows, '', 'https://current.example/')).toBeNull()
    expect(initialOmniboxHighlight([], 'git')).toBeNull()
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

describe('resolveUrlBarInput', () => {
  it('opens an internationalised domain rather than searching for it', () => {
    expect(resolveUrlBarInput('bücher.de')).toBe('https://bücher.de')
    expect(resolveUrlBarInput('пример.рф/путь')).toBe('https://пример.рф/путь')
    expect(resolveUrlBarInput('例え.jp')).toBe('https://例え.jp')
    // Thai vowel signs are combining marks, not letters.
    expect(resolveUrlBarInput('ตัวอย่าง.ไทย')).toBe('https://ตัวอย่าง.ไทย')
  })

  it('opens a *.localhost dev server over http, like localhost itself', () => {
    expect(resolveUrlBarInput('app.localhost:5173')).toBe('http://app.localhost:5173')
    expect(resolveUrlBarInput('bücher.localhost:5173')).toBe('http://bücher.localhost:5173')
    expect(resolveUrlBarInput('localhost:3000/x')).toBe('http://localhost:3000/x')
    expect(resolveUrlBarInput('notlocalhost.com')).toBe('https://notlocalhost.com')
  })
})
