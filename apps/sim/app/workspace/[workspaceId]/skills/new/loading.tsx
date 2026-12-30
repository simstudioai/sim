'use client'

import { useParams } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'

/**
 * Back while the New skill route loads, so the segment does not inherit the Skills list chrome.
 */
export default function SkillCreateLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  return <DetailsPage backHref={`/workspace/${workspaceId}/skills`} />
}
