import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { canUseBenchmarks } from '@/lib/benchmarks/config'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { landingSettingsHref } from '@/lib/settings/landing'
import { BenchmarkConsole } from '@/app/(site)/benchmark/benchmark-console'
import { BenchmarkConsoleLoading } from '@/app/(site)/benchmark/benchmark-loading'

export const metadata: Metadata = { title: 'Benchmarks' }

export default async function BenchmarkConsolePage() {
  const session = await getSession()
  if (!session?.user?.id || !(await canUseBenchmarks(session.user.id))) notFound()
  const settingsHref = (await landingSettingsHref(session, 'admin')) ?? APP_ENTRY_PATH
  return (
    <Suspense fallback={<BenchmarkConsoleLoading />}>
      <BenchmarkConsole settingsHref={settingsHref} />
    </Suspense>
  )
}
