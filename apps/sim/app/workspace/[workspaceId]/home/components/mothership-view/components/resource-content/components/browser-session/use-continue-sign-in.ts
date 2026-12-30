'use client'

import { useCallback, useSyncExternalStore } from 'react'
import type {
  BrowserBringBackResult,
  BrowserContinueSignInError,
  BrowserImportProfile,
} from '@sim/desktop-bridge'
import { toast } from '@sim/emcn'
import type { MutationState } from '@tanstack/react-query'
import {
  continuablePage,
  signInHintHost,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/sign-in-hosts'
import {
  supportsContinueSignIn,
  useBringSignInBack,
  useBrowserImportProfiles,
  useCancelSignInHandoff,
  usePendingSignIn,
  useStartSignInHandoff,
} from '@/hooks/queries/browser-import'

/** An error a newer shell adds reads as unknown. */
function notifyContinueError(error: BrowserContinueSignInError, browserLabel: string): void {
  switch (error) {
    case 'chrome-not-found':
      toast.error(`Couldn't find ${browserLabel} profile`, {
        description: 'Choose another one',
      })
      return
    case 'unsupported-page':
      toast.error("Couldn't continue sign-in in another browser", {
        description: "This page can't move to another browser",
      })
      return
    case 'launch-failed':
      toast.error(`Couldn't open ${browserLabel}`, { description: 'Open it, then try again' })
      return
    default:
      toast.error(`Couldn't open sign-in page in ${browserLabel}`)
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

interface UseContinueSignInProps {
  scopeId: string
  pageUrl: string | undefined
}

/**
 * Finishing a sign-in in the user's own browser and bringing the session back
 * (see `continueSignIn` on the desktop bridge). A shell without the bridge
 * methods, a platform without the importer, or a device with no importable
 * browser leaves `canContinue` false, and every surface built on this hides.
 */
export function useContinueSignIn({ scopeId, pageUrl }: UseContinueSignInProps) {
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

  // Server rendering has no origin to compare and no shell to continue in, so it offers nothing.
  const page = supported ? continuablePage(pageUrl, window.location.origin) : null
  // The profiles cache is shared with the import dialog, which older shells
  // also support, so cached profiles alone must not reveal this feature.
  const canContinue = supported && profiles.length > 0 && page !== null
  const hintHost = page ? signInHintHost(page) : null
  const replacesPending =
    pending !== null && page !== null && !isOnSite(page.hostname, pending.site)
  // Until the shell answers, an existing handoff may be pending; the hint's Continue would replace it.
  const hintVisible =
    canContinue &&
    pendingKnown &&
    pending === null &&
    hintHost !== null &&
    !dismissedHintHosts.has(hintHost)

  const continueIn = useCallback(
    async (profile: BrowserImportProfile) => {
      try {
        const result = await startHandoff(profile.id)
        if (result.error) notifyContinueError(result.error, profile.browserLabel)
      } catch {
        notifyContinueError('unknown', profile.browserLabel)
      }
    },
    [startHandoff]
  )

  const bringBack = useCallback(async () => {
    if (!pending || importing) return
    const { site, browserLabel } = pending
    try {
      const result = await importBack()
      // An older shell (no `retired`) ends the handoff on success, taking the notice with it.
      if (!result.error && result.cookiesImported > 0 && result.retired === undefined) {
        toast.success(`${site} sign-in brought back from ${browserLabel}`)
      }
    } catch {
      // The failure stays in the mutation state, which the notice shows.
    }
  }, [importBack, importing, pending])

  const cancel = useCallback(() => cancelHandoff(), [cancelHandoff])

  const dismissHint = useCallback(() => {
    if (!hintHost) return
    dismissedHintHosts.add(hintHost)
    for (const listener of dismissalListeners) listener()
  }, [hintHost])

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
    cancel,
    dismissHint,
  }
}

export type ContinueSignInController = ReturnType<typeof useContinueSignIn>
