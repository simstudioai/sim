import integrationsJson from '@sim/deployment-config/integrations.json'
import { describe, expect, it } from 'vitest'
import {
  resolveOAuthServiceForSlug,
  resolveServiceAccountIntegration,
} from '@/lib/integrations/oauth-service'
import type { Integration } from '@/lib/integrations/types'

const INTEGRATIONS = integrationsJson.integrations as readonly Integration[]

describe('resolveOAuthServiceForSlug', () => {
  it.concurrent('resolves integrations whose name differs from the OAuth service name', () => {
    const jsm = resolveOAuthServiceForSlug('jira-service-management')
    expect(jsm?.providerId).toBe('jira')
    expect(jsm?.serviceName).toBe('Jira')

    const slides = resolveOAuthServiceForSlug('google-slides')
    expect(slides?.providerId).toBe('google-drive')

    const monday = resolveOAuthServiceForSlug('monday')
    expect(monday?.providerId).toBe('monday')
  })

  it.concurrent('resolves integrations whose name matches the OAuth service name', () => {
    const jira = resolveOAuthServiceForSlug('jira')
    expect(jira?.providerId).toBe('jira')
    expect(jira?.serviceName).toBe('Jira')

    const gmail = resolveOAuthServiceForSlug('gmail')
    expect(gmail?.providerId).toBe('google-email')
  })

  it.concurrent('returns null for unknown slugs', () => {
    expect(resolveOAuthServiceForSlug('not-a-real-integration')).toBeNull()
  })

  it.concurrent('returns null for integrations without a credential picker', () => {
    const pickerless = INTEGRATIONS.find(
      (entry) => entry.authType === 'api-key' && !entry.oauthServiceId
    )
    expect(pickerless).toBeDefined()
    expect(resolveOAuthServiceForSlug(pickerless?.slug ?? '')).toBeNull()
  })

  it.concurrent('resolves an API-key integration whose key is a service-account credential', () => {
    const monaco = resolveOAuthServiceForSlug('monaco')
    expect(monaco?.providerId).toBe('monaco')
    expect(monaco?.serviceAccountProviderId).toBe('monaco-service-account')
    // Callers branch on this to open the service-account flow instead of OAuth.
    expect(monaco?.authType).toBe('service_account')
    expect(resolveOAuthServiceForSlug('jira')?.authType).toBe('oauth')
  })

  it.concurrent('carries an oauthServiceId on every OAuth entry, and each one resolves', () => {
    const missing = INTEGRATIONS.filter(
      (entry) => entry.authType === 'oauth' && !entry.oauthServiceId
    ).map((entry) => entry.slug)
    const unresolved = INTEGRATIONS.filter(
      (entry) => entry.oauthServiceId && resolveOAuthServiceForSlug(entry.slug) === null
    ).map((entry) => entry.slug)
    expect(missing).toEqual([])
    expect(unresolved).toEqual([])
  })
})

describe('resolveServiceAccountIntegration', () => {
  it.concurrent('keeps a named service instead of collapsing to the family default', () => {
    // Every Google integration issues the same google-service-account
    // credential, so a fuzzy matcher can silently answer Drive for all of
    // them. The user asked about Sheets; the link must land on Sheets.
    expect(resolveServiceAccountIntegration('google-sheets')?.slug).toBe('google-sheets')
    expect(resolveServiceAccountIntegration('gmail')?.slug).toBe('gmail')
    expect(resolveServiceAccountIntegration('confluence')?.slug).toBe('confluence')
  })

  it.concurrent('resolves a family name to its canonical slug, not an arbitrary member', () => {
    // Without an explicit canonical entry these fall through to fuzzy
    // matching, which answers whichever member sorts first (BigQuery).
    expect(resolveServiceAccountIntegration('google')?.slug).toBe('google-drive')
    expect(resolveServiceAccountIntegration('google-service-account')?.slug).toBe('google-drive')
    expect(resolveServiceAccountIntegration('atlassian')?.slug).toBe('jira')
    expect(resolveServiceAccountIntegration('atlassian-service-account')?.slug).toBe('jira')
  })

  it.concurrent('accepts provider values, display names, and stray casing', () => {
    expect(resolveServiceAccountIntegration('google-email')?.slug).toBe('gmail')
    expect(resolveServiceAccountIntegration('slack-custom-bot')?.slug).toBe('slack')
    expect(resolveServiceAccountIntegration('calcom')?.slug).toBe('cal-com')
    expect(resolveServiceAccountIntegration('Cal.com')?.slug).toBe('cal-com')
    expect(resolveServiceAccountIntegration('  NOTION  ')?.slug).toBe('notion')
  })

  it.concurrent(
    'accepts the space/underscore-normalized id forms the oauth guard steers toward',
    () => {
      // oauth_get_auth_link rejects `slack custom bot` / `notion_service_account`
      // and tells the agent to emit a service_account tag; the renderer must then
      // resolve those same readable forms or the connect control renders nothing.
      expect(resolveServiceAccountIntegration('slack custom bot')?.slug).toBe('slack')
      expect(resolveServiceAccountIntegration('notion_service_account')?.slug).toBe('notion')
      expect(resolveServiceAccountIntegration('google service account')?.slug).toBe('google-drive')
    }
  )

  it.concurrent('resolves the service account of an API-key integration', () => {
    // Monaco's block is labelled API key but saves the key as a service-account
    // credential; without a match the chat's setup card renders no field to paste into.
    expect(resolveServiceAccountIntegration('monaco-service-account')?.slug).toBe('monaco')
    expect(resolveServiceAccountIntegration('snowflake')?.slug).toBe('snowflake')
  })

  it.concurrent('returns null rather than inventing a link for unsupported input', () => {
    // The handler turns null into "use oauth_get_auth_link instead"; a wrong
    // match here would send the user to a modal that cannot take their key.
    expect(resolveServiceAccountIntegration('spotify')).toBeNull()
    expect(resolveServiceAccountIntegration('dropbox')).toBeNull()
    expect(resolveServiceAccountIntegration('')).toBeNull()
    expect(resolveServiceAccountIntegration('   ')).toBeNull()
  })
})
