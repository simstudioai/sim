import type { Metadata } from 'next'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'

/** A Slack onboarding token rides in the query, so it never leaves in a Referer. */
export const metadata: Metadata = { title: 'Connect', referrer: 'no-referrer' }

export default async function Page({ searchParams }: ProductPageProps<{ organizationId: string }>) {
  // Inlined at build time, so a normal build carries neither this branch nor the example data.
  if (process.env.SIM_PLATFORM_FIXTURES === '1') {
    const { ConnectRoute } = await import(
      '@/app/(product)/o/[organizationId]/connect/_components/fixtures/connect-page/connect-route'
    )
    return <ConnectRoute searchParams={searchParams} />
  }
  // Loaded only here, so a fixture build never evaluates the data seam.
  const { LiveConnectRoute } = await import(
    '@/app/(product)/o/[organizationId]/connect/_components/connect-page/live-connect-route'
  )
  return <LiveConnectRoute searchParams={await searchParams} />
}
