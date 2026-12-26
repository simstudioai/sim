'use client'

import { useParams } from 'next/navigation'
import { NotFoundState } from '@/app/workspace/[workspaceId]/components/error'

export default function WorkspaceNotFound() {
  const { workspaceId } = useParams<{ workspaceId?: string }>()
  return <NotFoundState homeHref={workspaceId ? `/workspace/${workspaceId}` : '/'} />
}
