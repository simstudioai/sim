import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { AccessBoundary } from '@/app/(product)/_components/workspace/access-required/access-boundary'
import { FileView } from '@/app/(product)/_components/workspace/files/file-view/file-view'
import { resolvePlatformMode } from '@/app/(product)/_lib/data/mode'
import type { ProductPageProps } from '@/app/(product)/_lib/route-props'

export const metadata: Metadata = { title: 'File' }

/** Rendered per request: a build must never prerender a viewer's page. */
export const dynamic = 'force-dynamic'

export default async function Page({
  params,
}: ProductPageProps<{ workspaceId: string; fileId: string }>) {
  if (resolvePlatformMode() !== 'live') notFound()
  const { workspaceId, fileId } = await params
  return (
    <AccessBoundary
      workspaceId={workspaceId}
      configKey='hideFilesTab'
      current='files'
      layout='canvas'
    >
      <FileView key={fileId} workspaceId={workspaceId} fileId={fileId} />
    </AccessBoundary>
  )
}
