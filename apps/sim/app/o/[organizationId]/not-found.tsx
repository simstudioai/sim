'use client'

import { useParams } from 'next/navigation'
import { organizationRoutes } from '@/lib/navigation/paths'
import { NotFoundState } from '@/app/workspace/[workspaceId]/components/error'

export default function OrganizationNotFound() {
  const { organizationId } = useParams<{ organizationId?: string }>()
  return (
    <NotFoundState homeHref={organizationId ? organizationRoutes(organizationId).home : '/o'} />
  )
}
