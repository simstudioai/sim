'use client'

import { Chip, ChipLink } from '@sim/emcn'
import { usePathname } from 'next/navigation'
import { SIM_NEW_TAB_PATH } from '@/lib/navigation/browser-extension'

interface ExtensionUnavailableProps {
  scope: 'organization' | 'workspace' | 'chat'
  onRetry?: () => void
  onBackToChat?: () => void
}

export function ExtensionUnavailable({ scope, onRetry, onBackToChat }: ExtensionUnavailableProps) {
  const newTab = usePathname() === SIM_NEW_TAB_PATH
  return (
    <main className='flex h-dvh flex-col items-center justify-center gap-4 bg-[var(--bg)] p-6 text-small text-[var(--text-body)]'>
      <p>This {scope} is unavailable.</p>
      {onRetry && <Chip onClick={onRetry}>Retry</Chip>}
      {onBackToChat ? (
        <Chip onClick={onBackToChat}>Back to chat</Chip>
      ) : newTab ? (
        <ChipLink href='/home' target='_blank' rel='noopener noreferrer'>
          Open Sim
        </ChipLink>
      ) : (
        <ChipLink href='/extension'>Back to chat</ChipLink>
      )}
    </main>
  )
}
