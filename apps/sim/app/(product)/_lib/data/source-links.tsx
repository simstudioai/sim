'use client'

import type { ReactNode } from 'react'
import { useSession } from '@/lib/auth/client'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import {
  SourceHistoryProvider,
  SourceOpenSurfaceProvider,
  useSourceNavigation,
} from '@/hooks/sim-search/source-history'

/**
 * Records what the viewer opens from Search and chat: a knowledge document joins their recently
 * viewed sources, and an open from a live integration counts toward its Search use. Only a viewer
 * with member-scoped Search records anything.
 */
export function LiveSourceHistory({ children }: { children: ReactNode }) {
  const { organization, searchAccess } = useOrganization()
  const { data: session } = useSession()
  return (
    <SourceHistoryProvider
      organizationId={searchAccess.memberScoped ? organization.id : undefined}
      userId={session?.user?.id}
    >
      {children}
    </SourceHistoryProvider>
  )
}

/** A chat's sources count as opened from its mode: Assistant answers, or the agent's turns. */
export function ChatSourceSurface({
  destination,
  children,
}: {
  destination: 'agent' | 'assistant'
  children: ReactNode
}) {
  return <SourceOpenSurfaceProvider surface={destination}>{children}</SourceOpenSurfaceProvider>
}

interface SourceLink {
  url?: string
  title?: string
  connectorType?: string
}

/**
 * A source link's click: records the open, then in the desktop app, with a chat panel mounted,
 * opens a plain click in the panel's browser tab. Modified clicks and the web browser keep the
 * link's own behavior. Absent without a URL.
 */
export function useSourceLinkClick({ url, title, connectorType }: SourceLink) {
  const navigate = useSourceNavigation({ url: url ?? '', title, connectorType })
  return url ? navigate : undefined
}
