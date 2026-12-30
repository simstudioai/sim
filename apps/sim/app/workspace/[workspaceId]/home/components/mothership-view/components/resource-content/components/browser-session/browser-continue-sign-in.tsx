'use client'

import type { BrowserBringBackResult, BrowserPendingSignIn } from '@sim/desktop-bridge'
import {
  Chip,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@sim/emcn'
import { ChevronDown, Globe, X } from '@sim/emcn/icons'
import { importErrorMessage } from '@/components/browser-import/browser-import-dialog'
import { BrowserNotice } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-notice'
import type { ContinueSignInController } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/use-continue-sign-in'

interface BrowserContinueSignInMenuItemsProps {
  controller: ContinueSignInController
  /** Wraps an action so it runs once the menu has closed. */
  afterClose: (action: () => void) => () => void
}

/** "Continue in Chrome", or a picker when several browsers or profiles can take the page. */
export function BrowserContinueSignInMenuItems({
  controller,
  afterClose,
}: BrowserContinueSignInMenuItemsProps) {
  const { canContinue, profiles, replacesPending, continueIn } = controller
  if (!canContinue) return null
  const suffix = replacesPending ? ' instead' : ''

  return (
    <>
      <DropdownMenuSeparator />
      {profiles.length === 1 ? (
        <DropdownMenuItem onSelect={afterClose(() => void continueIn(profiles[0]))}>
          <Globe />
          Continue in {profiles[0].label}
          {suffix}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Globe />
            Continue in another browser{suffix}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {profiles.map((profile) => (
              <DropdownMenuItem
                key={profile.id}
                onSelect={afterClose(() => void continueIn(profile))}
              >
                {profile.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </>
  )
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
  if (importing) return `Checking ${browserLabel} for your ${site} sign-in…`
  if (outcome?.error === 'keychain-unavailable') {
    return `Couldn't read ${browserLabel}'s sign-ins. Try again and choose Always Allow when macOS asks`
  }
  if (outcome?.error === 'unknown') {
    return `Couldn't bring sign-in back from ${browserLabel}. Try again`
  }
  if (outcome?.error === 'nothing-imported') {
    return `${browserLabel} has no working ${site} sign-in`
  }
  if (outcome?.error) return importErrorMessage(outcome.error)
  if (outcome?.cookiesImported === 0) {
    return `${browserLabel} has no ${site} sign-in yet. Finish signing in there (choose “Stay signed in” if offered), then try again`
  }
  if (broughtBack) {
    return `Brought back ${site} from ${browserLabel}. Still signed out? Finish signing in there, then bring it back again`
  }
  return `Finish signing in to ${site} in ${browserLabel}, then bring your sign-in back. If macOS asks about ${browserLabel} Safe Storage, choose Always Allow`
}

/** After a failed or empty bring-back the next one is a retry. */
function bringBackLabel(
  { browserLabel, broughtBack }: BrowserPendingSignIn,
  importing: boolean,
  outcome: BrowserBringBackResult | null
): string {
  if (importing) return `Checking ${browserLabel}…`
  if (outcome && (outcome.error || outcome.cookiesImported === 0)) return 'Try again'
  return broughtBack ? 'Bring back again' : 'Bring sign-in back'
}

interface BrowserContinueSignInNoticeProps {
  controller: ContinueSignInController
}

/** Asks to bring a pending sign-in back, or suggests continuing on a known sign-in page. */
export function BrowserContinueSignInNotice({ controller }: BrowserContinueSignInNoticeProps) {
  const {
    pending,
    starting,
    importing,
    bringBackOutcome,
    hintVisible,
    profiles,
    continueIn,
    bringBack,
    cancel,
    dismissHint,
  } = controller

  if (pending) {
    return (
      <BrowserNotice
        message={pendingMessage(pending, importing, bringBackOutcome)}
        actions={
          <>
            {/* aria-disabled, not disabled: disabling the focused chip would drop keyboard focus. */}
            <Chip
              variant='primary'
              aria-disabled={importing}
              aria-busy={importing}
              className='aria-disabled:pointer-events-none aria-disabled:opacity-60'
              onClick={() => void bringBack()}
            >
              {bringBackLabel(pending, importing, bringBackOutcome)}
            </Chip>
            <Chip onClick={cancel}>{pending.broughtBack ? 'Done' : 'Cancel'}</Chip>
          </>
        }
      />
    )
  }

  if (!hintVisible) return null
  const [onlyChoice] = profiles
  return (
    <BrowserNotice
      message={`Signing in with a passkey? Finish in ${
        profiles.length === 1 ? onlyChoice.browserLabel : 'your own browser'
      } and bring your sign-in back`}
      actions={
        <>
          {profiles.length === 1 ? (
            <Chip disabled={starting} onClick={() => void continueIn(onlyChoice)}>
              {starting ? 'Continuing…' : `Continue in ${onlyChoice.label}`}
            </Chip>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Chip rightIcon={ChevronDown} disabled={starting}>
                  {starting ? 'Continuing…' : 'Choose browser'}
                </Chip>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end' width='menu'>
                {profiles.map((profile) => (
                  <DropdownMenuItem key={profile.id} onSelect={() => void continueIn(profile)}>
                    {profile.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Chip iconOnly leftIcon={X} aria-label='Dismiss sign-in hint' onClick={dismissHint} />
        </>
      }
    />
  )
}
