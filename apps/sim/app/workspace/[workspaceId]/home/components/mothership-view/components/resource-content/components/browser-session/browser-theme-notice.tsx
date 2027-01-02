'use client'

import { Chip } from '@sim/emcn'
import { X } from '@sim/emcn/icons'
import { sendBrowserPanelAction } from '@/lib/browser-agent/transport'
import { BrowserNotice } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-notice'

interface BrowserThemeNoticeProps {
  scopeId: string
  onDismiss: () => void
}

/**
 * Offered after Sim's theme changes while a page is open: many sites read the
 * colour scheme only on load, so a reload is what brings them into line.
 */
export function BrowserThemeNotice({ scopeId, onDismiss }: BrowserThemeNoticeProps) {
  return (
    <BrowserNotice
      message='Some sites apply theme changes after a reload'
      actions={
        <>
          <Chip onClick={() => sendBrowserPanelAction('reload', {}, scopeId)}>Reload page</Chip>
          <Chip iconOnly leftIcon={X} aria-label='Dismiss theme notice' onClick={onDismiss} />
        </>
      }
    />
  )
}
