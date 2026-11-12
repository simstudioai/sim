import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'

export const metadata: Metadata = { title: 'Knowledge bases' }

/** Rendered per request: a build must never prerender a viewer's page. */
export const dynamic = 'force-dynamic'

export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  if (resolvePlatformMode() !== 'live') notFound()
  const [{ workspaceId }, { KnowledgeList }] = await Promise.all([
    params,
    import(
      '@/app/(product)/workspace/[workspaceId]/knowledge/_components/knowledge-list/knowledge-list'
    ),
  ])
  return <KnowledgeList workspaceId={workspaceId} />
}
