import { describe, expect, it } from 'vitest'
import {
  continuablePage,
  importErrorMessage,
  signInHintHost,
} from '@/app/(product)/_lib/data/browser-sign-in'
import type { BrowserImportError } from '@/app/(product)/_lib/data/desktop/model'

const APP_ORIGIN = 'https://www.sim.ai'

function hintFor(url: string | undefined): string | null {
  const page = continuablePage(url, APP_ORIGIN)
  return page ? signInHintHost(page) : null
}

describe('signInHintHost', () => {
  it.each([
    'https://accounts.google.com/v3/signin/identifier',
    'https://signin.aws.amazon.com/oauth',
    'https://us-east-1.signin.aws.amazon.com/oauth',
    'https://d-1234567890.awsapps.com/login',
    'https://us-east-1.signin.aws/platform/login',
    'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    'https://login.live.com/login.srf',
    'https://acme.okta.com/app/UserHome',
    'https://acme.oktapreview.com/',
    'https://github.com/login/oauth/authorize?client_id=x',
    'https://github.com/sessions/two-factor/webauthn',
    'https://appleid.apple.com/sign-in',
    'https://acme.us.auth0.com/u/login',
  ])('offers the hint on %s', (url) => {
    expect(hintFor(url)).toBe(new URL(url).hostname)
  })

  it.each([
    ['a lookalike that only starts with the host', 'https://accounts.google.com.evil.com/'],
    ['a lookalike that only ends with the suffix', 'https://evil-okta.com/'],
    ['the bare wildcard suffix', 'https://okta.com/'],
    ['the same host over plain http', 'http://accounts.google.com/'],
    ['a GitHub page that is not a sign-in', 'https://github.com/simstudioai/sim'],
    ['the AWS access portal after sign-in', 'https://d-1234567890.awsapps.com/start'],
    ['a GitHub path that only starts with login', 'https://github.com/loginx'],
    ['an ordinary site', 'https://example.com/login'],
    ['a blank tab', 'about:blank'],
    ['nothing', undefined],
    ['garbage', 'not a url'],
  ])('stays quiet on %s', (_label, url) => {
    expect(hintFor(url)).toBeNull()
  })
})

describe('continuablePage', () => {
  it("never offers Sim's own pages, which the shell refuses to hand off", () => {
    expect(continuablePage(`${APP_ORIGIN}/workspace/w1/home`, APP_ORIGIN)).toBeNull()
    expect(continuablePage('https://sim.ai/login', APP_ORIGIN)?.hostname).toBe('sim.ai')
  })

  it.each([
    'https://user@accounts.google.com/signin',
    'https://user:secret@accounts.google.com/signin',
    'https://:secret@accounts.google.com/signin',
  ])('never offers %s, whose embedded credentials the shell refuses', (url) => {
    expect(continuablePage(url, APP_ORIGIN)).toBeNull()
  })
})

describe('importErrorMessage', () => {
  it('names an error from a newer desktop shell as an unknown failure', () => {
    const fromNewerShell = 'quarantined-profile' as BrowserImportError

    expect(importErrorMessage(fromNewerShell)).toBe(importErrorMessage('unknown'))
  })

  it('never answers with an inherited object property', () => {
    expect(importErrorMessage('constructor' as BrowserImportError)).toBe(
      importErrorMessage('unknown')
    )
  })
})
