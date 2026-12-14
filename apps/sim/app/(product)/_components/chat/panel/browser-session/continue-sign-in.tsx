'use client'

import { Button } from '@sim/emcn/button'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { InlineNotice } from '@sim/emcn/status'
import {
  importErrorMessage,
  type useContinueSignIn,
} from '@/app/(product)/_lib/data/browser-sign-in'
import type {
  BrowserBringBackResult,
  BrowserPendingSignIn,
} from '@/app/(product)/_lib/data/desktop'

type ContinueSignIn = ReturnType<typeof useContinueSignIn>

/**
 * The browser menu's "Continue in Chrome", or a picker when several browsers or profiles can take
 * the page. Empty when no installed browser can continue it.
 */
export function continueSignInActions(
  signIn: ContinueSignIn,
  afterClose: (action: () => void) => () => void
): MenuAction[] {
  const { canContinue, profiles, replacesPending, continueIn } = signIn
  const [first, ...rest] = profiles
  if (!canContinue || !first) return []
  const suffix = replacesPending ? ' instead' : ''
  if (rest.length === 0)
    return [
      {
        id: 'continue-sign-in',
        label: `Continue in ${first.label}${suffix}`,
        separatorBefore: true,
        onSelect: afterClose(() => void continueIn(first)),
      },
    ]
  const [head, ...tail] = profiles.map(
    (profile): MenuAction => ({
      id: `continue-sign-in:${profile.id}`,
      label: profile.label,
      onSelect: afterClose(() => void continueIn(profile)),
    })
  )
  return [
    {
      id: 'continue-sign-in',
      label: `Continue in another browser${suffix}`,
      separatorBefore: true,
      children: [head, ...tail],
    },
  ]
}

/**
 * What the notice says about a handoff. A failed or empty bring-back explains
 * itself first; once something came back, the reloaded page shows whether the
 * sign-in took, so the notice only offers to bring it back again.
 */
function pendingMessage(
  { site, browserLabel, broughtBack }: BrowserPendingSignIn,
  importing: boolean,
  outcome: BrowserBringBackResult | null
): string {
  if (importing) return `Checking ${browserLabel} for your ${site} sign-in...`
  if (outcome?.error === 'keychain-unavailable') {
    return `Failed to read ${browserLabel}’s sign-ins. Try again and choose Always Allow when macOS asks.`
  }
  if (outcome?.error === 'unknown') {
    return `Failed to bring your sign-in back from ${browserLabel}. Try again.`
  }
  if (outcome?.error === 'nothing-imported') {
    return `Failed to bring a working ${site} sign-in back from ${browserLabel}.`
  }
  if (outcome?.error) return importErrorMessage(outcome.error)
  if (outcome?.cookiesImported === 0) {
    return `No ${site} sign-in found in ${browserLabel} yet. Finish signing in there (choose “Stay signed in” if offered), then try again.`
  }
  if (broughtBack) {
    return `Brought back ${site} from ${browserLabel}. Still signed out? Finish signing in there, then bring it back again.`
  }
  return `Finish signing in to ${site} in ${browserLabel}, then bring your sign-in back. If macOS asks about ${browserLabel} Safe Storage, choose Always Allow.`
}

/** After a failed or empty bring-back the next one is a retry. */
function bringBackLabel(
  { browserLabel, broughtBack }: BrowserPendingSignIn,
  importing: boolean,
  outcome: BrowserBringBackResult | null
): string {
  if (importing) return `Checking ${browserLabel}...`
  if (outcome && (outcome.error || outcome.cookiesImported === 0)) return 'Try again'
  return broughtBack ? 'Bring back again' : 'Bring sign-in back'
}

interface ContinueSignInNoticeProps {
  signIn: ContinueSignIn
}

/** Asks to bring a pending sign-in back, or suggests continuing on a known sign-in page. */
export function ContinueSignInNotice({ signIn }: ContinueSignInNoticeProps) {
  const { pending, starting, importing, bringBackOutcome, hintVisible, profiles } = signIn
  if (pending)
    return (
      <InlineNotice
        message={pendingMessage(pending, importing, bringBackOutcome)}
        action={
          <>
            <Button size='sm' disabled={importing} onClick={() => void signIn.bringBack()}>
              {bringBackLabel(pending, importing, bringBackOutcome)}
            </Button>
            <Button size='sm' onClick={signIn.cancel}>
              {pending.broughtBack ? 'Done' : 'Cancel'}
            </Button>
          </>
        }
      />
    )
  const [onlyChoice] = profiles
  if (!hintVisible || !onlyChoice) return null
  return (
    <InlineNotice
      message={`Signing in with a passkey? Finish in ${
        profiles.length === 1 ? onlyChoice.browserLabel : 'your own browser'
      } and bring your sign-in back.`}
      action={
        <>
          {profiles.length === 1 ? (
            <Button
              size='sm'
              disabled={starting}
              onClick={() => void signIn.continueIn(onlyChoice)}
            >
              {`Continue in ${onlyChoice.label}`}
            </Button>
          ) : (
            <Menu
              label='Choose browser'
              icon={null}
              triggerSize='sm'
              align='end'
              disabled={starting}
              actions={profiles.map(
                (profile): MenuAction => ({
                  id: `continue-sign-in:${profile.id}`,
                  label: profile.label,
                  onSelect: () => void signIn.continueIn(profile),
                })
              )}
            />
          )}
          <Button
            label='Dismiss sign-in hint'
            iconLeft='I105'
            size='sm'
            onClick={signIn.dismissHint}
          />
        </>
      }
    />
  )
}
