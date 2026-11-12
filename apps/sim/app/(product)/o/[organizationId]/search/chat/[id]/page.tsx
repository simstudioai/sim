import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'

export const metadata: Metadata = { title: 'Assistant Search' }

export default async function Page({
  params,
}: ProductPageProps<{ organizationId: string; id: string }>) {
  if (resolvePlatformMode() !== 'live') notFound()
  const [{ id }, { LiveSearchRoute }] = await Promise.all([
    params,
    import(
      '@/app/(product)/o/[organizationId]/search/_components/search-surface/live-search-route'
    ),
  ])
  return <LiveSearchRoute chatId={id} />
}
