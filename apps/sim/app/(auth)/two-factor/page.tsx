import { Suspense } from 'react'
import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import TwoFactorLoading from '@/app/(auth)/two-factor/loading'
import { TwoFactorForm } from '@/app/(auth)/two-factor/two-factor-form'

export const metadata: Metadata = {
  title: 'Two-factor authentication',
}

export const dynamic = 'force-dynamic'

/** Better Auth's pending-challenge cookie, under its default prefix with and without `__Secure-`. */
const PENDING_CHALLENGE_COOKIES = ['better-auth.two_factor', '__Secure-better-auth.two_factor']

export default async function TwoFactorPage() {
  const cookieStore = await cookies()
  const hasPendingChallenge = PENDING_CHALLENGE_COOKIES.some((name) => cookieStore.has(name))

  return (
    <Suspense fallback={<TwoFactorLoading />}>
      <TwoFactorForm hasPendingChallenge={hasPendingChallenge} />
    </Suspense>
  )
}
