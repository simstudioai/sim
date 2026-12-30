'use client'

import { Chip, ChipLink } from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'
import { usePathname } from 'next/navigation'
import { SIM_NEW_TAB_PATH } from '@/lib/navigation/browser-extension'
import { ExtensionNotice } from '@/app/extension/notice'

interface ExtensionUnavailableProps {
  scope: 'organization' | 'workspace' | 'chat'
  onRetry?: () => void
  onBackToChat?: () => void
}

export function ExtensionUnavailable({ scope, onRetry, onBackToChat }: ExtensionUnavailableProps) {
  const newTab = usePathname() === SIM_NEW_TAB_PATH
  return (
    <ExtensionNotice
      title={`This ${scope} is unavailable`}
      action={
        <>
          {onRetry && (
            <Chip leftIcon={RefreshCw} onClick={onRetry}>
              Try again
            </Chip>
          )}
          {onBackToChat ? (
            <Chip onClick={onBackToChat}>Back to chat</Chip>
          ) : newTab ? (
            <ChipLink href='/home' target='_blank' rel='noopener noreferrer'>
              Open Sim
            </ChipLink>
          ) : (
            <ChipLink href='/extension'>
              {scope === 'workspace' ? 'Choose another workspace' : 'Back to chat'}
            </ChipLink>
          )}
        </>
      }
    />
  )
}
