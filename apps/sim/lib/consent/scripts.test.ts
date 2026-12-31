/**
 * @vitest-environment jsdom
 * @vitest-environment-options {"url":"https://www.sim.ai","referrer":"https://example.com/referral?email=private@example.com#secret"}
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { trackGoogleEvent, trackGooglePageView } from '@/lib/analytics/google'
import { getGooglePageLocation, updateGooglePageContext } from '@/lib/consent/google-context'
import {
  type ConsentScriptCallbackInfo,
  getGlobalConsentScripts,
  GOOGLE_ANALYTICS_ID,
} from '@/lib/consent/scripts'

const CALLBACK_INFO: ConsentScriptCallbackInfo = {
  id: 'test-script',
  elementId: 'test-script',
  hasConsent: false,
  consents: {
    necessary: true,
    functionality: false,
    experience: false,
    measurement: false,
    marketing: false,
  },
}

/** The queued gtag commands as plain lists, for comparing their contents. */
function queued(): unknown[][] {
  return window.dataLayer.map((command) => Array.from(command as ArrayLike<unknown>))
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production')
  document.title = 'Sim'
})

afterEach(() => {
  window.dataLayer = []
  Reflect.deleteProperty(window, 'gtag')
  window.history.replaceState({}, '', '/')
})

describe('consent scripts', () => {
  it('preserves campaign attribution while removing private parameters from the Google page context', () => {
    window.history.replaceState(
      {},
      '',
      '/signup?utm_source=google&utm_medium=cpc&utm_campaign=agents&gclid=click-id&email=private@example.com&token=secret#account'
    )
    window.dataLayer = []
    Reflect.deleteProperty(window, 'gtag')

    getGlobalConsentScripts()[0]?.onBeforeLoad?.(CALLBACK_INFO)

    expect(queued()[0]).toEqual([
      'set',
      expect.objectContaining({
        page_location: `${window.location.origin}/signup?utm_source=google&utm_medium=cpc&utm_campaign=agents&gclid=click-id`,
      }),
    ])
  })

  it('removes query parameters and fragments from the initial Google page context', () => {
    window.history.replaceState({}, '', '/signup?email=private@example.com#account')
    window.dataLayer = []
    Reflect.deleteProperty(window, 'gtag')

    getGlobalConsentScripts()[0]?.onBeforeLoad?.(CALLBACK_INFO)

    expect(queued()[0]).toEqual([
      'set',
      expect.objectContaining({ page_location: `${window.location.origin}/signup` }),
    ])
  })

  it('queues each command as an arguments object, the only shape gtag.js reads', () => {
    window.history.replaceState({}, '', '/signup')
    getGlobalConsentScripts()[0]?.onBeforeLoad?.(CALLBACK_INFO)
    trackGoogleEvent('sign_up', { method: 'email' })

    expect(window.dataLayer.length).toBeGreaterThan(1)
    for (const command of window.dataLayer) {
      expect(Object.prototype.toString.call(command)).toBe('[object Arguments]')
    }
  })

  it.each(['https://sim.ai', 'https://www.sim.ai'])(
    'accepts the official production origin %s',
    (origin) => {
      expect(getGooglePageLocation(`${origin}/library`)).toBe(`${origin}/library`)
    }
  )

  it.each([
    'https://sim.ai.evil.example/',
    'https://evil.example/?url=https://www.sim.ai',
    'https://staging.sim.ai/',
    'https://dev.sim.ai/',
    'https://www.sim.ai:8443/',
    'http://www.sim.ai/',
    'http://localhost:3000/',
    'https://self-hosted.example/',
    'not a URL',
  ])('rejects collection from an unapproved origin %s', (url) => {
    expect(getGooglePageLocation(url)).toBeUndefined()
  })

  it('does not register the Google loader outside a production build', () => {
    vi.stubEnv('NODE_ENV', 'development')

    expect(getGlobalConsentScripts().some((script) => script.id === 'gtag')).toBe(false)
    expect(getGooglePageLocation('https://www.sim.ai/library')).toBeUndefined()
  })

  it.each(['/extension', '/extension/o/org-id', '/%65xtension/workspace-id'])(
    'does not register third-party tracking scripts for %s',
    (path) => {
      window.history.replaceState({}, '', path)

      expect(getGlobalConsentScripts()).toEqual([])
      expect(getGooglePageLocation(window.location.href)).toBeUndefined()
    }
  )

  it('stops Google events when navigating into the extension and resumes on public pages', () => {
    window.history.replaceState({}, '', '/library')
    getGlobalConsentScripts()[0]?.onBeforeLoad?.(CALLBACK_INFO)
    window.dataLayer = []
    window.history.pushState({}, '', '/extension/o/private-org?utm_source=google')

    trackGooglePageView('/extension/o/private-org')
    trackGoogleEvent('sign_up', { method: 'email' })

    expect(window.dataLayer).toEqual([])

    window.history.pushState({}, '', '/extension-guide')
    trackGooglePageView('/extension-guide')
    expect(queued()).toContainEqual([
      'event',
      'page_view',
      {
        page_path: '/extension-guide',
        page_location: 'https://www.sim.ai/extension-guide',
        send_to: GOOGLE_ANALYTICS_ID,
      },
    ])
  })

  it('removes extension scope IDs from referrals to public pages', () => {
    window.history.replaceState({}, '', '/library')
    getGlobalConsentScripts()[0]?.onBeforeLoad?.(CALLBACK_INFO)

    updateGooglePageContext(window.location.href, 'https://www.sim.ai/extension/o/private-org')

    expect(queued().at(-1)).toEqual([
      'set',
      expect.objectContaining({ page_referrer: 'https://www.sim.ai/extension' }),
    ])
  })

  it.each([
    ['/workspace/workspace-id', 'https://customer-idp.example/app/sim'],
    ['/home', 'https://github.com/login/oauth/authorize'],
    ['/desktop/auth', 'https://accounts.google.com/'],
    ['/signup', 'https://customer-idp.example/'],
  ])('hides the site a sign-in returned to %s from', (path, referrer) => {
    window.history.replaceState({}, '', path)
    getGlobalConsentScripts()[0]?.onBeforeLoad?.(CALLBACK_INFO)

    updateGooglePageContext(window.location.href, referrer)

    expect(queued().at(-1)).toEqual(['set', expect.objectContaining({ page_referrer: '' })])
  })

  it('keeps supported campaign parameters and removes unknown parameters and fragments', () => {
    expect(
      getGooglePageLocation(
        'https://www.sim.ai/?utm_source=google&utm_medium=cpc&utm_campaign=agents&utm_id=123&utm_term=automation&utm_content=hero&gclid=g&dclid=d&gbraid=b&wbraid=w&token=secret&email=private@example.com#secret'
      )
    ).toBe(
      'https://www.sim.ai/?utm_source=google&utm_medium=cpc&utm_campaign=agents&utm_id=123&utm_term=automation&utm_content=hero&gclid=g&dclid=d&gbraid=b&wbraid=w'
    )
  })

  it.each([
    ['/workspace/workspace-id/w/workflow-id', '/workspace'],
    ['/workspace/workspace-id/knowledge/kb-id/document-id', '/workspace'],
    ['/workspace/workspace-id/files/file-id', '/workspace'],
    ['/workspace/workspace-id/tables/table-id', '/workspace'],
    ['/o/org-id/chat/chat-id', '/o'],
    ['/chat/customer-identifier', '/chat'],
    ['/resume/workflow-id/execution-id/context-id', '/resume'],
    ['/invite/invitation-id', '/invite'],
    ['/unsubscribe/token', '/unsubscribe'],
    ['/f/share-token', '/f'],
    ['/w/workflow-id', '/w'],
    ['/account/settings/privacy', '/account'],
    ['/selfhost/settings/general', '/selfhost'],
    ['/slack-search/connect/signed-token', '/slack-search'],
    ['/slack-search/install/team-id', '/slack-search'],
    ['/credential-groups/enroll/signed-token', '/credential-groups/enroll'],
    ['/enterprise/claim/signed-token', '/enterprise/claim'],
    ['/offers/claim/offer-id', '/offers/claim'],
    ['/%66/share-token', '/f'],
    ['/%77orkspace/workspace-id/w/workflow-id', '/workspace'],
  ])('removes resource IDs and access tokens from %s', (path, expected) => {
    expect(getGooglePageLocation(`https://www.sim.ai${path}?utm_source=google&secret=token`)).toBe(
      `https://www.sim.ai${expected}?utm_source=google`
    )
  })

  it('uses grouped paths for the page-view path and later referral context', () => {
    window.history.replaceState({}, '', '/f/share-token?secret=value')
    getGlobalConsentScripts()[0]?.onBeforeLoad?.(CALLBACK_INFO)
    window.history.pushState({}, '', '/workspace/workspace-id/files/file-id')
    trackGooglePageView('/workspace/workspace-id/files/file-id')

    expect(queued()).toContainEqual([
      'event',
      'page_view',
      {
        page_path: '/workspace',
        page_location: 'https://www.sim.ai/workspace',
        send_to: GOOGLE_ANALYTICS_ID,
      },
    ])
    expect(
      queued()
        .filter((row) => row[0] === 'set')
        .at(-1)
    ).toEqual(['set', expect.objectContaining({ page_referrer: 'https://www.sim.ai/f' })])
  })

  it('keeps signup context current after a virtual navigation', () => {
    window.history.replaceState({}, '', '/?utm_source=google')
    getGlobalConsentScripts()[0]?.onBeforeLoad?.(CALLBACK_INFO)
    window.history.pushState({}, '', '/signup?utm_campaign=agents&token=secret')
    document.title = 'Sign up — Sim'

    trackGooglePageView('/signup')
    trackGoogleEvent('sign_up', { method: 'email' })

    expect(
      queued()
        .filter((row) => row[0] === 'set')
        .at(-1)
    ).toEqual([
      'set',
      {
        page_location: 'https://www.sim.ai/signup?utm_campaign=agents',
        page_referrer: 'https://www.sim.ai/?utm_source=google',
        page_title: 'Sign up — Sim',
      },
    ])
    expect(queued()).toContainEqual([
      'event',
      'sign_up',
      { method: 'email', send_to: GOOGLE_ANALYTICS_ID },
    ])
    expect(queued().filter((row) => row[0] === 'event' && row[1] === 'page_view')).toHaveLength(1)
  })

  it('uses the preceding sanitized virtual page as the referrer without changing it for same-page events', () => {
    window.history.replaceState({}, '', '/library?utm_source=google&email=private@example.com')
    getGlobalConsentScripts()[0]?.onBeforeLoad?.(CALLBACK_INFO)
    expect(queued()[0]).toEqual([
      'set',
      expect.objectContaining({ page_referrer: 'https://example.com/' }),
    ])

    window.history.pushState({}, '', '/pricing?secret=token')
    trackGooglePageView('/pricing')
    window.history.pushState({}, '', '/signup?token=secret#account')
    trackGooglePageView('/signup')
    trackGoogleEvent('sign_up', { method: 'email' })

    expect(
      queued()
        .filter((row) => row[0] === 'set')
        .at(-1)
    ).toEqual([
      'set',
      expect.objectContaining({
        page_location: 'https://www.sim.ai/signup',
        page_referrer: 'https://www.sim.ai/pricing',
      }),
    ])
  })

  it.each([
    '/workspace/workspace-id/knowledge/kb/document',
    '/o/org-id/settings',
    '/chat/customer-chat',
    '/f/customer-form',
  ])(
    'does not transmit a user-defined title from %s in the initial or virtual page context',
    (path) => {
      window.history.replaceState({}, '', path)
      document.title = 'Private acquisition plan for private@example.com'
      getGlobalConsentScripts()[0]?.onBeforeLoad?.(CALLBACK_INFO)
      expect(queued()[0]).toEqual(['set', expect.objectContaining({ page_title: 'Sim' })])

      window.history.pushState({}, '', '/workspace/other-workspace-id/home')
      trackGooglePageView('/workspace/other-workspace-id/home')
      expect(
        queued()
          .filter((row) => row[0] === 'set')
          .at(-1)
      ).toEqual(['set', expect.objectContaining({ page_title: 'Sim' })])
    }
  )
})
