import { notFound } from 'next/navigation'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'

/**
 * A workspace's integrations moved to its organization's integration center. Fixture servers have
 * no workspace to resolve.
 */
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; path?: string[] }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  if (resolvePlatformMode() !== 'live') notFound()
  const [{ workspaceId, path = [] }, query] = await Promise.all([params, searchParams])
  const { redirectLegacyWorkspaceUrl } = await import('@/app/(product)/_lib/data/legacy-redirects')
  return redirectLegacyWorkspaceUrl(workspaceId, ['integrations', ...path], query)
}
