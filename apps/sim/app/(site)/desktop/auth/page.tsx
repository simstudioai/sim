import { isValidEmailSyntax } from '@sim/utils/string'
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { auth, enforceTwoFactorRequirement } from '@/lib/auth'
import { isSsoEnabled } from '@/lib/core/config/env-flags'
import { getOAuthProviderStatus } from '@/app/(auth)/components/oauth-provider-checker'
import { AuthorizeHandoff } from '@/app/(site)/desktop/auth/authorize-handoff'
import { ProviderSignIn } from '@/app/(site)/desktop/auth/provider-sign-in'
import {
  buildDesktopAuthPath,
  isValidHandoffState,
  parseLoopbackPort,
} from '@/app/(site)/desktop/auth/validation'
import { DesktopHandoffShell } from '@/app/(site)/desktop/components/desktop-handoff-shell'

export const metadata: Metadata = {
  title: 'Sign in to Sim Desktop',
  robots: { index: false },
}

export const dynamic = 'force-dynamic'

interface DesktopAuthPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function InvalidRequest() {
  return (
    <DesktopHandoffShell
      title='Sign-in link incomplete'
      description='Open the Sim desktop app and choose Sign In to start again.'
    />
  )
}

/**
 * Desktop login landing. The desktop app opens this page in the system browser
 * with a one-time state and the port of a local 127.0.0.1 loopback listener.
 * Once the browser session is authenticated, an explicit Continue click mints
 * a better-auth one-time token and sends it to the loopback (RFC 8252 §7.3) —
 * no OS scheme registration needed. The gesture gate matters: state and port
 * are attacker-choosable in a crafted link, so a bare GET must never mint a
 * token (whoever holds the loopback port receives it). The app redeems the
 * token same-origin against /api/auth/one-time-token/verify, which sets the
 * session cookie in its partition.
 */
export default async function DesktopAuthPage({ searchParams }: DesktopAuthPageProps) {
  const params = await searchParams
  const state = typeof params.state === 'string' ? params.state : ''
  const port = parseLoopbackPort(typeof params.port === 'string' ? params.port : '')
  if (!isValidHandoffState(state) || port === null) {
    return <InvalidRequest />
  }

  // A database read even if the session cookie cache is turned back on, so a
  // revoked session goes to sign-in instead of a confirm screen whose token
  // mint is doomed to fail.
  const hdrs = await headers()
  const session = await enforceTwoFactorRequirement(
    await auth.api.getSession({ headers: hdrs, query: { disableCookieCache: true } })
  )
  if (!session?.user) {
    const callbackUrl = buildDesktopAuthPath(state, port)
    // The app passes along the sign-in method the user already picked there,
    // and for SSO the email they entered, so the browser does not ask again.
    // Anything unknown or unavailable falls back to the full login page.
    const provider = params.provider
    if (provider === 'sso' && isSsoEnabled) {
      const ssoParams = new URLSearchParams({ callbackUrl })
      if (typeof params.email === 'string' && isValidEmailSyntax(params.email)) {
        ssoParams.set('email', params.email)
      }
      redirect(`/sso?${ssoParams.toString()}`)
    }
    if (provider === 'google' || provider === 'github' || provider === 'microsoft') {
      const { googleAvailable, githubAvailable, microsoftAvailable } =
        await getOAuthProviderStatus()
      const available = {
        google: googleAvailable,
        github: githubAvailable,
        microsoft: microsoftAvailable,
      }
      if (available[provider]) {
        return <ProviderSignIn provider={provider} callbackURL={callbackUrl} />
      }
    }
    redirect(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`)
  }

  return <AuthorizeHandoff state={state} port={port} email={session.user.email} />
}
