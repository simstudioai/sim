import { Suspense } from 'react'
import type { Metadata } from 'next'
import TwoFactorLoading from '@/app/(auth)/two-factor/loading'
import { TwoFactorForm } from '@/app/(auth)/two-factor/two-factor-form'

export const metadata: Metadata = {
  title: 'Two-factor authentication',
}

export const dynamic = 'force-dynamic'

export default function TwoFactorPage() {
  return (
    <Suspense fallback={<TwoFactorLoading />}>
      <TwoFactorForm />
    </Suspense>
  )
}
