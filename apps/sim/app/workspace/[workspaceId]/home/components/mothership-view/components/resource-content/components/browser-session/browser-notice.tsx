import type { ReactNode } from 'react'
import { Banner } from '@sim/emcn'

interface BrowserNoticeProps {
  message: ReactNode
  actions: ReactNode
}

/**
 * A non-modal notice docked under the browser toolbar as a plain Banner strip; a long message
 * wraps rather than truncating. The notices carry several actions, which Banner's single
 * `actionLabel` can't express, so they go in as children. Only the message is a live region, so
 * a changing button label is not announced a second time.
 */
export function BrowserNotice({ message, actions }: BrowserNoticeProps) {
  return (
    <Banner>
      <div className='flex items-center justify-between gap-3'>
        <p role='status' className='min-w-0 text-sm'>
          {message}
        </p>
        <div className='flex shrink-0 items-center gap-0.5'>{actions}</div>
      </div>
    </Banner>
  )
}
