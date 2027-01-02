import { Suspense } from 'react'
import type { Metadata } from 'next'
import { PermissionAccessBoundary } from '@/components/access-requests/permission-access-boundary'
import { Document } from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/document'
import DocumentLoading from '@/app/workspace/[workspaceId]/knowledge/[id]/[documentId]/loading'

interface DocumentPageProps {
  params: Promise<{
    workspaceId: string
    id: string
    documentId: string
  }>
  searchParams: Promise<{
    kbName?: string
    docName?: string
  }>
}

export async function generateMetadata({ searchParams }: DocumentPageProps): Promise<Metadata> {
  const { docName } = await searchParams
  return { title: docName || 'Document' }
}

export default async function DocumentChunksPage({ params, searchParams }: DocumentPageProps) {
  const [{ workspaceId, id, documentId }, { kbName, docName }] = await Promise.all([
    params,
    searchParams,
  ])

  return (
    <Suspense fallback={<DocumentLoading />}>
      <PermissionAccessBoundary configKey='hideKnowledgeBaseTab'>
        <Document
          workspaceId={workspaceId}
          knowledgeBaseId={id}
          documentId={documentId}
          knowledgeBaseName={kbName}
          documentName={docName}
        />
      </PermissionAccessBoundary>
    </Suspense>
  )
}
