'use client'

import { useSyncExternalStore } from 'react'
import type { BrowserBringBackResult, BrowserContinueSignInResult } from '@sim/desktop-bridge'
import type { MutationState } from '@tanstack/react-query'
import { toast } from '@/lib/toast/sink'
import type {
  BrowserImportError,
  BrowserImportProfile,
} from '@/app/(product)/_lib/data/desktop/model'
import {
  supportsContinueSignIn,
  useBringSignInBack,
  useBrowserImportProfiles,
  useCancelSignInHandoff,
  usePendingSignIn,
  useStartSignInHandoff,
} from '@/hooks/queries/browser-import'

const IMPORT_ERROR_MESSAGES: Record<BrowserImportError, string> = {
  'unsupported-platform': 'Importing from another browser is only supported on macOS.',
  'chrome-not-found': 'Failed to find that browser profile.',
  'keychain-unavailable':
    'Sim needs your permission to read that browser’s saved data. Allow the Keychain prompt and try again.',
  'keychain-item-missing': 'Open that browser once, then import again.',
  'profile-unreadable':
    'Failed to read that browser’s data. Try quitting the other browser, then import again.',
  'unsupported-schema': 'Sim cannot read that browser’s data format yet.',
  'nothing-imported': 'Nothing from that profile could be imported.',
  'vault-unavailable':
    'This device cannot store passwords securely, so saved passwords were not imported.',
  unknown: 'Failed to import from that browser.',
}

/** A newer desktop shell can report an error this page does not know yet; it reads as unknown. */
export function importErrorMessage(error: BrowserImportError): string {
  return Object.hasOwn(IMPORT_ERROR_MESSAGES, error)
    ? IMPORT_ERROR_MESSAGES[error]
    : IMPORT_ERROR_MESSAGES.unknown
}

/** An error a newer shell adds reads as unknown. */
function continueErrorMessage(
  error: NonNullable<BrowserContinueSignInResult['error']>,
  browserLabel: string
): string {
  switch (error) {
    case 'chrome-not-found':
      return `That ${browserLabel} profile no longer exists. Choose another one.`
    case 'unsupported-page':
      return 'This page cannot be continued in another browser.'
    case 'launch-failed':
      return `Failed to open ${browserLabel}. Open it, then try again.`
    default:
      return `Failed to open this page in ${browserLabel}. Try again.`
  }
}

/** A bring-back that threw reads like one the shell reported as unknown. */
const FAILED_BRING_BACK: BrowserBringBackResult = {
  cookiesImported: 0,
  cookiesSkipped: 0,
  error: 'unknown',
}

/**
 * The settled bring-back's outcome worth showing, or null. A retired one (the
 * handoff was cancelled or replaced while it ran) wrote nothing and is ignored.
 */
function bringBackOutcomeOf(
  state: MutationState<BrowserBringBackResult> | undefined
): BrowserBringBackResult | null {
  if (state?.status === 'error') return FAILED_BRING_BACK
  if (state?.status !== 'success' || !state.data || state.data.retired) return null
  return state.data
}

/**
 * One choice per profile, except for browsers that open a handed-off page in
 * whichever profile is in front (Arc, Dia): those get one choice, named for
 * the browser, since picking a profile would not be honored.
 */
function continueChoices(profiles: readonly BrowserImportProfile[]): BrowserImportProfile[] {
  const offeredBrowsers = new Set<string>()
  const choices: BrowserImportProfile[] = []
  for (const profile of profiles) {
    if (profile.opensChosenProfile !== false) {
      choices.push(profile)
    } else if (!offeredBrowsers.has(profile.browserId)) {
      offeredBrowsers.add(profile.browserId)
      choices.push({ ...profile, label: profile.browserLabel })
    }
  }
  return choices
}

/** Whether `hostname` belongs to the registrable domain `site`. */
function isOnSite(hostname: string, site: string): boolean {
  return hostname === site || hostname.endsWith(`.${site}`)
}

interface SignInHost {
  host: string
  /** Match the host's subdomains instead of the host itself. */
  subdomains?: true
  /** Restrict to these path prefixes; omit for the whole host. */
  paths?: readonly string[]
}

/**
 * Sign-in pages that commonly offer a passkey or security key the built-in browser cannot complete.
 * A hint only: the browser menu offers the same action on every https page, so a missing host costs
 * a suggestion, not the feature.
 */
const SIGN_IN_HOSTS: readonly SignInHost[] = [
  { host: 'accounts.google.com' },
  { host: 'signin.aws.amazon.com' },
  { host: 'signin.aws.amazon.com', subdomains: true },
  // Identity Center's `/start` is the signed-in portal; `/login` hands off to `<region>.signin.aws`.
  { host: 'awsapps.com', subdomains: true, paths: ['/login'] },
  { host: 'signin.aws', subdomains: true },
  { host: 'login.microsoftonline.com' },
  // Microsoft's US Government (GCC High, DoD) and China clouds sign in here.
  { host: 'login.microsoftonline.us' },
  { host: 'login.partner.microsoftonline.cn' },
  { host: 'login.live.com' },
  { host: 'okta.com', subdomains: true },
  { host: 'oktapreview.com', subdomains: true },
  { host: 'github.com', paths: ['/login', '/sessions/two-factor'] },
  { host: 'appleid.apple.com' },
  { host: 'auth0.com', subdomains: true },
]

/**
 * The page as a URL when another browser can continue it: https without embedded credentials, and
 * not one of Sim's own pages on `appOrigin`, all of which the shell refuses to hand off.
 */
export function continuablePage(url: string | undefined, appOrigin: string): URL | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.username || parsed.password) return null
    return parsed.protocol === 'https:' && parsed.origin !== appOrigin ? parsed : null
  } catch {
    return null
  }
}

function matchesPath(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

/**
 * The host to key the hint by when `page` is a known sign-in page, or null. Hosts match on label
 * boundaries, so `accounts.google.com.evil.com` or `evil-okta.com` never qualify.
 */
export function signInHintHost({ hostname, pathname }: URL): string | null {
  const matched = SIGN_IN_HOSTS.some(({ host, subdomains, paths }) => {
    const hostMatches = subdomains ? hostname.endsWith(`.${host}`) : hostname === host
    return hostMatches && (!paths || matchesPath(pathname, paths))
  })
  return matched ? hostname : null
}

/** Hosts whose hint the user dismissed, for as long as the app stays open. */
const dismissedHintHosts = new Set<string>()
const dismissalListeners = new Set<() => void>()

function subscribeToDismissals(listener: () => void): () => void {
  dismissalListeners.add(listener)
  return () => {
    dismissalListeners.delete(listener)
  }
}

const dismissalCount = () => dismissedHintHosts.size

/**
 * Finishing a sign-in in the user's own browser and bringing the session back (`continueSignIn` on
 * the desktop bridge). A shell without the bridge methods, a platform without the importer, or a
 * device with no importable browser leaves `canContinue` false, and every surface built on it hides.
 */
export function useContinueSignIn(scopeId: string, pageUrl: string | undefined) {
  const supported = supportsContinueSignIn()
  const { data: importProfiles = [] } = useBrowserImportProfiles(supported)
  const profiles = continueChoices(importProfiles)
  const { data: pendingData = null, isSuccess: pendingKnown } = usePendingSignIn(scopeId, supported)
  const pending = supported ? pendingData : null
  const { mutateAsync: startHandoff, isPending: starting } = useStartSignInHandoff(scopeId)
  const { bringBack: importBack, latest } = useBringSignInBack(scopeId)
  const importing = latest?.status === 'pending'
  const bringBackOutcome = bringBackOutcomeOf(latest)
  const { mutate: cancelHandoff } = useCancelSignInHandoff(scopeId)
  useSyncExternalStore(subscribeToDismissals, dismissalCount, dismissalCount)

  const page = supported ? continuablePage(pageUrl, window.location.origin) : null
  // The profiles cache is shared with the import dialog, which older shells also support, so cached
  // profiles alone must not reveal this feature.
  const canContinue = supported && profiles.length > 0 && page !== null
  const hintHost = page ? signInHintHost(page) : null
  const replacesPending =
    pending !== null && page !== null && !isOnSite(page.hostname, pending.site)
  // Until the shell answers, a handoff may be pending; the hint's Continue would replace it.
  const hintVisible =
    canContinue &&
    pendingKnown &&
    pending === null &&
    hintHost !== null &&
    !dismissedHintHosts.has(hintHost)

  const continueIn = async (profile: BrowserImportProfile) => {
    try {
      const result = await startHandoff(profile.id)
      if (result.error) toast.error(continueErrorMessage(result.error, profile.browserLabel))
    } catch {
      toast.error(continueErrorMessage('unknown', profile.browserLabel))
    }
  }

  const bringBack = async () => {
    if (!pending || importing) return
    const { site, browserLabel } = pending
    try {
      const result = await importBack()
      // An older shell (no `retired`) ends the handoff on success, taking the notice with it.
      if (!result.error && result.cookiesImported > 0 && result.retired === undefined) {
        toast.success(`Brought back your ${site} sign-in from ${browserLabel}`)
      }
    } catch {
      // The failure stays in the mutation state, which the notice shows.
    }
  }

  return {
    profiles,
    canContinue,
    pending,
    starting,
    importing,
    bringBackOutcome,
    replacesPending,
    hintVisible,
    continueIn,
    bringBack,
    cancel: () => cancelHandoff(),
    dismissHint: () => {
      if (!hintHost) return
      dismissedHintHosts.add(hintHost)
      for (const listener of dismissalListeners) listener()
    },
  }
}
