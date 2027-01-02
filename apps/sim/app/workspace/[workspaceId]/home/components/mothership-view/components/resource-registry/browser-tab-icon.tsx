'use client'

import { useState } from 'react'
import { cn, Spinner } from '@sim/emcn'
import { CircleAlert, Globe, Volume2, VolumeX } from '@sim/emcn/icons'
import { browserTabHostname, shouldShowBrowserTabSpinner } from '@/lib/browser-agent/tab-label'
import { faviconSrc } from '@/lib/favicon/url'
import { useBrowserSessionStore } from '@/stores/browser-session/store'

interface BrowserTabIconProps {
  /** Native tab id, which is also the browser resource's id. */
  tabId: string
  /** Desktop browser scope the tab lives in; without one the icon is a plain globe. */
  scopeId?: string
  className?: string
}

/**
 * Resource-strip icon for one live browser page: its favicon, a spinner while
 * it loads without one, the globe otherwise. While the agent works in the tab,
 * an accent spinner shows where it is without moving the user's selection. A
 * playing or muted page shows a speaker as a marker; Mute tab is the control.
 */
export function BrowserTabIcon({ tabId, scopeId, className }: BrowserTabIconProps) {
  const tab = useBrowserSessionStore((state) =>
    scopeId ? state.sessions[scopeId]?.tabs.find((entry) => entry.tabId === tabId) : undefined
  )
  const agentWorking = useBrowserSessionStore((state) => {
    const session = scopeId ? state.sessions[scopeId] : undefined
    return Boolean(
      session &&
      session.automationTabId === tabId &&
      (session.automationActive || session.agentRunIds.length > 0)
    )
  })
  /** Outcome of the favicon request for one hostname; the image remounts per host. */
  const [favicon, setFavicon] = useState<{ hostname: string; status: 'loaded' | 'failed' } | null>(
    null
  )

  const hostname = tab ? browserTabHostname(tab.url) : null
  const faviconStatus = hostname && favicon?.hostname === hostname ? favicon.status : null
  const faviconLoaded = faviconStatus === 'loaded'
  const faviconFailed = faviconStatus === 'failed'
  const showSpinner = shouldShowBrowserTabSpinner(
    tab?.loading ?? false,
    hostname,
    faviconLoaded ? hostname : null
  )

  return (
    <span className={cn('relative flex items-center justify-center', className)}>
      {agentWorking ? (
        <span
          role='img'
          aria-label='Sim is using this tab'
          className='flex size-full items-center justify-center'
        >
          <Spinner className='text-[var(--brand-blue)]' />
        </span>
      ) : tab?.issue ? (
        <span
          role='img'
          aria-label='Page problem'
          className='flex size-full items-center justify-center'
        >
          <CircleAlert className='size-4 text-[var(--text-icon)]' />
        </span>
      ) : tab?.audible || tab?.muted ? (
        <span
          role='img'
          aria-label={tab.muted ? 'Muted' : 'Playing audio'}
          className='flex size-full items-center justify-center text-[var(--text-icon)]'
        >
          {tab.muted ? <VolumeX className='size-4' /> : <Volume2 className='size-4' />}
        </span>
      ) : (
        <>
          {hostname && !faviconFailed && (
            <img
              key={hostname}
              src={faviconSrc(hostname)}
              alt=''
              className={cn('size-4', !faviconLoaded && 'pointer-events-none absolute opacity-0')}
              onLoad={() => setFavicon({ hostname, status: 'loaded' })}
              onError={() => setFavicon({ hostname, status: 'failed' })}
            />
          )}
          {showSpinner ? (
            <span
              role='img'
              aria-label='Loading'
              className='flex size-full items-center justify-center'
            >
              <Spinner />
            </span>
          ) : !faviconLoaded || faviconFailed ? (
            <Globe className='size-4 text-[var(--text-icon)]' />
          ) : null}
        </>
      )}
    </span>
  )
}
