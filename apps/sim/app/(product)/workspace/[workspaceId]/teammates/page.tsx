import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'

export const metadata: Metadata = { title: 'Teammates' }

/** Rendered per request: a build must never prerender a viewer's page. */
export const dynamic = 'force-dynamic'

export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  if (resolvePlatformMode() !== 'live') notFound()
  const [{ workspaceId }, { TeammatesTab }] = await Promise.all([
    params,
    import(
      '@/app/(product)/workspace/[workspaceId]/teammates/_components/teammates-tab/teammates-tab'
    ),
  ])
  return <TeammatesTab workspaceId={workspaceId} />
}
