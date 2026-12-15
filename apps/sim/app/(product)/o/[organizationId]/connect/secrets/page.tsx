import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'

export const metadata: Metadata = { title: 'Generic Secrets' }

export default async function Page({ searchParams }: ProductPageProps<{ organizationId: string }>) {
  // Example data keeps no member secrets, so only live data serves this page.
  if (resolvePlatformMode() !== 'live') notFound()
  const { LiveMemberSecretsRoute } = await import(
    '@/app/(product)/o/[organizationId]/connect/_components/member-secrets/live-member-secrets-route'
  )
  return <LiveMemberSecretsRoute searchParams={await searchParams} />
}
