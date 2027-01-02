import { Suspense } from 'react'
import type { Metadata } from 'next'
import { PermissionAccessBoundary } from '@/components/access-requests/permission-access-boundary'
import TableLoading from '@/app/workspace/[workspaceId]/tables/[tableId]/loading'
import { Table } from './table'

export const metadata: Metadata = {
  title: 'Table',
}

/**
 * Table-detail page entry. `Table` reads URL query params via nuqs (which uses
 * `useSearchParams` internally), so it must sit under a Suspense boundary. The
 * fallback renders the real chrome so a suspend never shows a blank frame.
 */
interface TablePageProps {
  params: Promise<{ workspaceId: string; tableId: string }>
}

export default async function TablePage({ params }: TablePageProps) {
  const { workspaceId, tableId } = await params
  return (
    <Suspense fallback={<TableLoading />}>
      <PermissionAccessBoundary configKey='hideTablesTab'>
        <Table workspaceId={workspaceId} tableId={tableId} />
      </PermissionAccessBoundary>
    </Suspense>
  )
}
