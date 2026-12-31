'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Chip, cn, useNativeSurfaceOcclusionReady } from '@sim/emcn'
import { useSession } from '@/lib/auth/client'
import type { AppSession } from '@/lib/auth/session-response'
import { recoverFromStaleSession, reloadAsCurrentUser } from '@/lib/auth/stale-session-recovery'

interface Viewer {
  userId: string
  /** The person behind the session: the admin while impersonating, otherwise the user. */
  actorId: string
}

function toViewer(session: AppSession): Viewer | null {
  if (!session?.user) return null
  const userId = session.user.id
  return { userId, actorId: session.session?.impersonatedBy ?? userId }
}

/**
 * Cleanly logs out when the session dies while the app is mounted, and reloads
 * when it comes back as someone else.
 *
 * The workspace shell's auth gate is a Server Component, so it only re-evaluates
 * on a server render — a session that expires or is revoked mid-visit leaves the
 * SPA mounted and silently failing every request, with nothing to redirect it.
 * This watches the canonical session query for that transition instead.
 *
 * Detection keys off the transition, never off a single failed request: it
 * activates only once a session that was live settles to `null`. A signed-out
 * visitor never arms it (there was no session to lose), and `error` is excluded
 * so an offline blip or a 5xx can never masquerade as an expiry.
 *
 * Recovery goes through {@link recoverFromStaleSession}: an expired session's
 * cookies are never cleared server-side (better-auth's customSession plugin
 * swallows the deletion headers), and a request still carrying a session cookie
 * gets bounced off /login. The helper signs out (which clears the cookies
 * without requiring a live session), wipes per-user client state, and only
 * navigates when the sign-out succeeded — navigating after a failed sign-out
 * would recreate the redirect loop.
 *
 * Another tab that signs in as someone else, or starts or stops impersonating,
 * swaps the shared cookie under this one. The session then returns a different
 * user than the one this tab loaded for, so the tab goes through
 * {@link reloadAsCurrentUser}, which keeps the new session. The reloaded page
 * starts from the new user, so it cannot loop.
 */
export function SessionExpired() {
  const { data: session, isPending, error } = useSession()
  const startedRef = useRef(false)
  const reloadStartedRef = useRef(false)
  const [viewer, setViewer] = useState<Viewer | null>(null)
  /** Set once and kept: clearing the previous person's data also empties the session query. */
  const [switchedTo, setSwitchedTo] = useState<Viewer | null>(null)
  const [wasImpersonation, setWasImpersonation] = useState(false)
  const [failed, setFailed] = useState(false)

  const current = toViewer(session)
  if (!viewer && current) {
    setViewer(current)
  }
  if (viewer && current && !switchedTo && current.userId !== viewer.userId) {
    setSwitchedTo(current)
  }
  if (!wasImpersonation && session?.session?.impersonatedBy) {
    setWasImpersonation(true)
  }

  const userChanged = switchedTo !== null
  const sameActor = viewer?.actorId === switchedTo?.actorId
  const expired = !userChanged && viewer !== null && !isPending && !error && !current
  const nativeSurfaceReady = useNativeSurfaceOcclusionReady(expired || userChanged, 'takeover')

  const attemptRecovery = useCallback(() => {
    setFailed(false)
    void recoverFromStaleSession().then((recovered) => {
      if (!recovered) setFailed(true)
    })
  }, [])

  useEffect(() => {
    if (!expired || startedRef.current) return
    startedRef.current = true
    attemptRecovery()
  }, [expired, attemptRecovery])

  const reload = useCallback(() => {
    void reloadAsCurrentUser({ preserveRecentImpersonations: sameActor })
  }, [sameActor])

  useEffect(() => {
    if (!userChanged || reloadStartedRef.current) return
    reloadStartedRef.current = true
    reload()
  }, [userChanged, reload])

  if (!expired && !userChanged) {
    return null
  }

  const subject = wasImpersonation ? 'The impersonation session expired' : 'Your session expired'
  const showsFailure = failed && !userChanged
  const expiredMessage = failed
    ? `${subject}, but signing out failed.`
    : `${subject}. Signing you out...`

  return (
    <main
      className='fixed inset-0 z-[var(--z-takeover)] flex flex-col items-center justify-center gap-3 bg-[var(--bg)] p-6 text-center'
      style={{ visibility: nativeSurfaceReady ? undefined : 'hidden' }}
      data-native-surface-occlusion='takeover'
    >
      <p
        className={cn(
          'text-sm',
          showsFailure ? 'text-[var(--text-error)]' : 'text-[var(--text-secondary)]'
        )}
      >
        {userChanged ? 'You switched accounts. Reloading...' : expiredMessage}
      </p>
      {/* An unsaved-work prompt can cancel the reload and leave this cover up. */}
      {userChanged && (
        <Chip variant='primary' onClick={reload}>
          Reload
        </Chip>
      )}
      {showsFailure && (
        <Chip variant='primary' onClick={attemptRecovery}>
          Try again
        </Chip>
      )}
    </main>
  )
}
