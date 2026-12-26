import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { isEmailPasswordAuthEnabled, isSsoEnabled } from '@/lib/core/config/env-flags'
import SSOForm from '@/ee/sso/components/sso-form'

export const metadata: Metadata = {
  title: 'Single sign-on',
}

export const dynamic = 'force-dynamic'

export default async function SSOPage() {
  if (!isSsoEnabled) {
    redirect('/login')
  }

  return <SSOForm emailPasswordEnabled={isEmailPasswordAuthEnabled} />
}
