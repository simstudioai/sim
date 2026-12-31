'use client'

import { useEffect } from 'react'
import { useSession } from '@/lib/auth/client'
import { SocketProvider } from '@/app/workspace/providers/socket-provider'
import { followIdentityBoundariesInOtherTabs } from '@/stores'

interface WorkspaceRootLayoutProps {
  children: React.ReactNode
}

export default function WorkspaceRootLayout({ children }: WorkspaceRootLayoutProps) {
  const session = useSession()

  useEffect(() => followIdentityBoundariesInOtherTabs(), [])

  const user = session.data?.user
    ? {
        id: session.data.user.id,
        name: session.data.user.name ?? undefined,
        email: session.data.user.email,
      }
    : undefined

  return (
    <SocketProvider user={user}>
      <div className='workspace-root'>{children}</div>
    </SocketProvider>
  )
}
