import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'

export const metadata: Metadata = { title: 'Workflows' }

/** Rendered per request: a build must never prerender a viewer's page. */
export const dynamic = 'force-dynamic'

export default async function Page({ params }: ProductPageProps<{ workspaceId: string }>) {
  if (resolvePlatformMode() !== 'live') notFound()
  const [{ workspaceId }, { WorkflowsRoute }] = await Promise.all([
    params,
    import(
      '@/app/(product)/workspace/[workspaceId]/workflows/_components/workflows-route/workflows-route'
    ),
  ])
  return <WorkflowsRoute workspaceId={workspaceId} />
}
