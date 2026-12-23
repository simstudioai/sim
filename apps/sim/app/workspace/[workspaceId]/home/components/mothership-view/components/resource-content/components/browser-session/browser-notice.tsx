import type { ReactNode } from 'react'
import { Banner } from '@sim/emcn'

interface BrowserNoticeProps {
  message: ReactNode
  actions: ReactNode
}

/**
 * A non-modal notice docked under the browser toolbar; a long message wraps
 * rather than truncating. Only the message is a live region, so a changing
 * button label is not announced a second time.
 */
export function BrowserNotice({ message, actions }: BrowserNoticeProps) {
  return (
    <Banner className='bg-transparent px-3 pt-0 pb-2'>
      <div className='flex items-center justify-between gap-2 rounded-md bg-[var(--surface-5)] p-2'>
        <p role='status' className='min-w-0 text-sm text-[var(--text-muted)]'>
          {message}
        </p>
        <div className='flex shrink-0 items-center gap-0.5'>{actions}</div>
      </div>
    </Banner>
  )
}
