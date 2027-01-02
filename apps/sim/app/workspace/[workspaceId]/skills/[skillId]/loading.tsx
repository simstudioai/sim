'use client'

import { useParams } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'

/**
 * Paints what `skill-detail.tsx` shows while its skill loads (Back only), so the segment does not
 * inherit the Skills list chrome.
 */
export default function SkillDetailLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  return <DetailsPage backHref={`/workspace/${workspaceId}/skills`} />
}
