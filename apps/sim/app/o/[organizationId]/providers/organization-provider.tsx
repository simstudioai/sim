'use client'

import { createContext, type ReactNode, useContext } from 'react'
import { useSession } from '@/lib/auth/client'
import type { OrganizationSurfaceContext } from '@/lib/organizations/surface'
import { SourceHistoryProvider } from '@/app/o/[organizationId]/providers/source-history-provider'
import { SocketProvider } from '@/app/workspace/providers/socket-provider'
import { useMothershipChatEvents } from '@/hooks/use-mothership-chat-events'
import { useSeedDeploymentShape } from '@/hooks/use-seed-deployment-shape'

const OrganizationContextValue = createContext<OrganizationSurfaceContext | null>(null)

interface OrganizationProviderProps {
  children: ReactNode
  context: OrganizationSurfaceContext
  /**
   * Whether the organization's socket and chat events are live. The socket provider stays
   * mounted either way, so turning this on (the extension's first send) never remounts the tree.
   */
  connect?: boolean
  /**
   * Use the socket and chat events already above, opening none of its own. Set inside a
   * workspace, whose socket must stay the one its children see.
   */
  inheritSocket?: boolean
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
  inheritSocket = false,
}: OrganizationProviderProps) {
  const { data: session } = useSession()
  useSeedDeploymentShape(context.deployment)
  useMothershipChatEvents(
    context.mothershipAvailable || context.searchAccess.memberScoped
      ? { organizationId: context.organization.id }
      : undefined,
    connect && !inheritSocket && context.deployment.chatEnabled
  )
  const content = context.searchAccess.memberScoped ? (
    <SourceHistoryProvider organizationId={context.organization.id} userId={session?.user?.id}>
      {children}
    </SourceHistoryProvider>
  ) : (
    children
  )
  return (
    <OrganizationContextValue.Provider value={context}>
      {inheritSocket ? (
        content
      ) : (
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
          {content}
        </SocketProvider>
      )}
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
