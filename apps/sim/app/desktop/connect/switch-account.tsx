'use client'

import { useState } from 'react'
import { AuthButton, type AuthButtonProps } from '@sim/auth-ui'
import { signOut } from '@/lib/auth/client'

interface SwitchAccountProps {
  /** Where to return once the right account is signed in. */
  returnTo: string
  variant?: AuthButtonProps['variant']
  label?: string
}

/**
 * Signs this browser out, then sends it to login with the desktop handoff page
 * (connect or sign-in) as the callback.
 *
 * A plain link to `/login` would not work: the middleware bounces `/login` back
 * to the app entry while any session cookie is set, so the wrong account has to
 * be cleared before the login page is reachable at all. For the same reason a
 * failed sign-out must not navigate — it would land the user right back where
 * they started with no explanation.
 */
export function SwitchAccount({
  returnTo,
  variant = 'primary',
  label = 'Switch account',
}: SwitchAccountProps) {
  const [status, setStatus] = useState<'idle' | 'working' | 'error'>('idle')

  const switchAccount = async () => {
    setStatus('working')
    try {
      await signOut()
    } catch {
      setStatus('error')
      return
    }
    window.location.assign(`/login?callbackUrl=${encodeURIComponent(returnTo)}`)
  }

  return (
    <AuthButton
      variant={variant}
      disabled={status === 'working'}
      onClick={() => void switchAccount()}
    >
      {status === 'working'
        ? 'Signing out…'
        : status === 'error'
          ? "Couldn't sign out. Try again."
          : label}
    </AuthButton>
  )
}
