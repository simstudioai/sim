'use client'

import { type ReactNode, useRef } from 'react'
import { Button } from '@sim/emcn/button'
import { PlatformSurface } from '@sim/emcn-platform/surface/platform-surface'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { ChatThread } from '@/app/(product)/_components/chat/conversation/chat-thread'
import styles from '@/app/(product)/_components/deployed-chat/deployed-chat.module.css'
import { DeployedChatComposer } from '@/app/(product)/_components/deployed-chat/deployed-chat-composer'
import { DeployedChatHeader } from '@/app/(product)/_components/deployed-chat/deployed-chat-header'
import { DesktopHost } from '@/app/(product)/_components/desktop-host/desktop-host'
import {
  NotificationSession,
  NotificationTray,
} from '@/app/(product)/_components/notification-tray/notification-tray'
import { ShellGate } from '@/app/(product)/_components/shell-gate/shell-gate'
import {
  type DeployedChatAccess,
  useDeployedChat,
  useDeployedChatAccess,
} from '@/app/(product)/_lib/data/deployed-chat/use-deployed-chat'
import { useMobileViewport } from '@/app/(product)/_lib/data/deployed-chat/use-mobile-viewport'
import { openLinkInNewTab } from '@/app/(product)/_lib/shared/row-links'

interface DeployedChatPageProps {
  identifier: string
  config: Extract<DeployedChatAccess, { status: 'ready' }>['config']
}

/** The conversation, filling the window: its owner's header, the thread and the composer. */
function DeployedChatPage({ identifier, config }: DeployedChatPageProps) {
  const page = useRef<HTMLElement>(null)
  useMobileViewport({ ref: page })
  const { owner, runtime, draft } = useDeployedChat(identifier, config)
  return (
    <main ref={page} className={styles.page}>
      <ChatThread
        runtime={runtime}
        header={<DeployedChatHeader owner={owner} />}
        composer={<DeployedChatComposer draft={draft} runtime={runtime} />}
      />
    </main>
  )
}

interface DeployedChatProps {
  identifier: string
  /** The sign-in a protected chat asks for, on Auth's own surface. */
  renderGate: (authType: Extract<DeployedChatAccess, { status: 'gated' }>['authType']) => ReactNode
}

/**
 * A workflow published as a chat, at `/chat/[identifier]`: the Platform's own thread and user input
 * with no sidebar and no panel, always light, since its owner's visitors never chose a theme.
 */
export function DeployedChat({ identifier, renderGate }: DeployedChatProps) {
  const access = useDeployedChatAccess(identifier)
  if (access.status === 'loading') return null
  if (access.status === 'gated') return renderGate(access.authType)
  return (
    <PlatformSurface theme='light'>
      {access.status === 'unavailable' ? (
        <ShellGate title='Chat unavailable' description='Try again later.' fullPage>
          <Button variant='primary' onClick={() => window.location.assign(APP_ENTRY_PATH)}>
            Open Sim
          </Button>
        </ShellGate>
      ) : (
        <NotificationSession>
          <DesktopHost />
          <DeployedChatPage identifier={identifier} config={access.config} />
          <NotificationTray history={[]} navigate={openLinkInNewTab} />
        </NotificationSession>
      )}
    </PlatformSurface>
  )
}
