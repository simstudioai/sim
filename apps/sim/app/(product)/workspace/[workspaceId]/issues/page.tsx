import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { readScenario } from '@/app/(product)/_lib/navigation'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'

export const metadata: Metadata = { title: 'Issues' }

/** Rendered per request: a build must never prerender a viewer's page. */
export const dynamic = 'force-dynamic'

export default async function Page({
  params,
  searchParams,
}: ProductPageProps<{ workspaceId: string }>) {
  const [{ workspaceId }, query] = await Promise.all([params, searchParams])
  // Inlined at build time, so a normal build carries neither this branch nor the example data.
  if (process.env.SIM_PLATFORM_FIXTURES === '1') {
    const [{ IssuesRoute }, { loadWorkspaceIssues }] = await Promise.all([
      import(
        '@/app/(product)/workspace/[workspaceId]/issues/_components/issues-route/issues-route'
      ),
      import('@/app/(product)/_fixtures'),
    ])
    const data = await loadWorkspaceIssues(readScenario(query.state), workspaceId)
    if (data) return <IssuesRoute data={data} />
  }
  // Issues have no backend yet, so live workspaces neither list nor link them.
  notFound()
}
