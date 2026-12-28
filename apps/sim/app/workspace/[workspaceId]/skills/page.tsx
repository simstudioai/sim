import { Suspense } from 'react'
import type { Metadata } from 'next'
import { Skills, SkillsFallback } from '@/app/workspace/[workspaceId]/skills/skills'

export const metadata: Metadata = {
  title: 'Skills',
}

/**
 * Skills page entry. `Skills` reads URL query params via nuqs (which uses
 * `useSearchParams` internally), so it must sit under a Suspense boundary. The
 * fallback renders the real page chrome so a suspend never shows a blank frame.
 */
export default async function SkillsPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params

  return (
    <Suspense fallback={<SkillsFallback workspaceId={workspaceId} />}>
      <Skills />
    </Suspense>
  )
}
