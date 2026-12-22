'use client'

import { createContext, type ReactNode, useContext } from 'react'
import dynamic from 'next/dynamic'
import { useSession } from '@/lib/auth/client'
import type { OrganizationSurfaceContext } from '@/lib/organizations/surface'
import { SocketProvider } from '@/app/workspace/providers/socket-provider'
import { useMothershipChatEvents } from '@/hooks/use-mothership-chat-events'
import { useSeedDeploymentShape } from '@/hooks/use-seed-deployment-shape'

/** Search's history recorder, loaded only for an organization with Search. */
const SourceHistoryProvider = dynamic(() =>
  import('@/ee/sim-search/components/source-history-provider').then((m) => m.SourceHistoryProvider)
)

const OrganizationContextValue = createContext<OrganizationSurfaceContext | null>(null)

interface OrganizationProviderProps {
  children: ReactNode
  context: OrganizationSurfaceContext
  connect?: boolean
}

/**
 * Provides the route-resolved organization and the viewer's standing in it to the
 * organization surface, and seeds the context's deployment shape before any child
 * renders, as the workspace host provider does for workspace routes. The layout
 * resolves the context on the server, so the first paint already knows the
 * organization's name, logo, and which features this deployment serves.
 */
export function OrganizationProvider({
  children,
  context,
  connect = true,
}: OrganizationProviderProps) {
  const { data: session } = useSession()
  useSeedDeploymentShape(context.deployment)
  useMothershipChatEvents(
    context.mothershipAvailable || context.searchAccess.memberScoped
      ? { organizationId: context.organization.id }
      : undefined,
    connect && context.deployment.chatEnabled
  )
  return (
    <OrganizationContextValue.Provider value={context}>
      <SocketProvider
        user={
          connect && session?.user
            ? {
                id: session.user.id,
                name: session.user.name ?? undefined,
                email: session.user.email,
              }
            : undefined
        }
      >
        {context.searchAccess.memberScoped ? (
          <SourceHistoryProvider
            organizationId={context.organization.id}
            userId={session?.user?.id}
          >
            {children}
          </SourceHistoryProvider>
        ) : (
          children
        )}
      </SocketProvider>
    </OrganizationContextValue.Provider>
  )
}

export function useOrganizationContext(): OrganizationSurfaceContext {
  const context = useContext(OrganizationContextValue)
  if (!context) {
    throw new Error('useOrganizationContext must be used within OrganizationProvider')
  }
  return context
}

export function useOptionalOrganizationContext(): OrganizationSurfaceContext | null {
  return useContext(OrganizationContextValue)
}
