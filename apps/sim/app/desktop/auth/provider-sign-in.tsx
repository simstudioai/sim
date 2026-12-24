'use client'

import { useState } from 'react'
import { AuthButton, AuthLinkButton } from '@sim/auth-ui'
import { getErrorMessage } from '@sim/utils/errors'
import { type SocialSignInProvider, startSocialSignIn } from '@/lib/auth/social-sign-in'
import { SignUpMarker } from '@/app/_shell/consent/sign-up-marker'
import { DesktopHandoffShell } from '@/app/desktop/components/desktop-handoff-shell'

const PROVIDER_LABELS: Record<SocialSignInProvider, string> = {
  google: 'Google',
  github: 'GitHub',
  microsoft: 'Microsoft',
}

interface ProviderSignInProps {
  provider: SocialSignInProvider
  /** This handoff page, where the provider returns the browser once signed in. */
  callbackURL: string
}

/**
 * Signed-out landing for a desktop sign-in the user started with a provider
 * button in the app: offers that provider directly instead of the full login
 * page, with the other methods one link away.
 */
export function ProviderSignIn({ provider, callbackURL }: ProviderSignInProps) {
  const [working, setWorking] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const label = PROVIDER_LABELS[provider]

  const signIn = async () => {
    const fallback = `Couldn't start ${label} sign-in. Try again.`
    setWorking(true)
    setErrorMessage(null)
    let message: string
    try {
      const result = await startSocialSignIn({
        provider,
        view: 'login',
        surface: 'auth_page',
        callbackURL,
      })
      if (!result.error) return
      message = result.error.message || fallback
    } catch (error) {
      message = getErrorMessage(error, fallback) || fallback
    }
    setErrorMessage(message)
    setWorking(false)
  }

  return (
    <DesktopHandoffShell
      title='Sign in to Sim Desktop'
      description={errorMessage ?? `Continue with ${label} to sign in the Sim desktop app.`}
    >
      <AuthButton fullWidth variant='primary' disabled={working} onClick={() => void signIn()}>
        {working ? 'Connecting…' : `Continue with ${label}`}
      </AuthButton>
      <AuthLinkButton fullWidth href={`/login?callbackUrl=${encodeURIComponent(callbackURL)}`}>
        Use another sign-in method
      </AuthLinkButton>
      <SignUpMarker />
    </DesktopHandoffShell>
  )
}
