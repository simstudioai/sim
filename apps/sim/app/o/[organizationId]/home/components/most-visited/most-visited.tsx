'use client'

import { type MouseEvent, useEffect, useState, useSyncExternalStore } from 'react'
import {
  type AppToExtensionMessage,
  extensionToAppMessageSchema,
} from '@sim/browser-extension-protocol'
import { cn, focusRingClass, OverflowText, Section } from '@sim/emcn'
import { Globe } from '@sim/emcn/icons'
import {
  externalLinkHostname,
  handleExternalLinkClick,
  linkSiteName,
} from '@/components/chat/source-link'
import { Favicon } from '@/components/favicon'
import { useDesktopRecentSites } from '@/hooks/queries/desktop-recent-sites'

interface Site {
  url: string
  name: string
}

interface SiteTilesProps {
  label: string
  /** Null holds one blank row of tiles until the sites arrive. */
  sites: readonly Site[] | null
  /** Where a tile opens: `_top` replaces the Chrome new tab, as Chrome's own tiles do. */
  target: '_blank' | '_top'
  onOpen?: (event: MouseEvent<HTMLAnchorElement>, url: string) => void
}

const TILE_CLASS = 'flex min-w-0 flex-col items-center gap-2 rounded-lg px-1 py-3'
const TILE_ICON_CLASS =
  'flex size-10 items-center justify-center rounded-full bg-[var(--surface-tile)]'

/**
 * Chrome-style site tiles: the site's icon on a round tile over its name, up to eight in a row once
 * the section is wide enough, so a narrow panel's tiles keep their room as a phone's do.
 */
function SiteTiles({ label, sites, target, onOpen }: SiteTilesProps) {
  if (sites?.length === 0) return null
  return (
    <Section label={label} empty={null}>
      <div className='grid grid-cols-4 gap-1 @min-[32rem]/section:grid-cols-8'>
        {!sites && (
          <span aria-hidden className={cn(TILE_CLASS, 'invisible')}>
            <span className={TILE_ICON_CLASS} />
            <span className='text-caption'>{'\u00a0'}</span>
          </span>
        )}
        {sites?.map((site) => (
          <a
            key={site.url}
            href={site.url}
            target={target}
            rel='noopener noreferrer'
            onClick={onOpen && ((event) => onOpen(event, site.url))}
            className={cn(
              TILE_CLASS,
              'transition-colors hover-hover:bg-[var(--surface-hover)]',
              focusRingClass
            )}
          >
            <span className={TILE_ICON_CLASS}>
              <Favicon
                host={externalLinkHostname(site.url)}
                className='size-5'
                fallback={<Globe aria-hidden className='size-5 text-[var(--text-icon)]' />}
              />
            </span>
            <OverflowText
              label={site.name}
              className='w-full text-center text-caption text-[var(--text-muted)]'
            />
          </a>
        ))}
      </div>
    </Section>
  )
}

interface DesktopRecentlyVisitedProps {
  /**
   * Opens a site where the tiles are, as the built-in browser's new tab does with its own page. A
   * modified click still opens a tab of its own.
   */
  onOpenSite?: (url: string) => void
}

/**
 * The sites the desktop app's built-in browser visited last. The shell keeps when each site was
 * last visited, not how often, so the section says Recently visited. A tile opens in that browser:
 * in a new tab of it, or in place when `onOpenSite` takes it.
 */
export function DesktopRecentlyVisited({ onOpenSite }: DesktopRecentlyVisitedProps) {
  const { data } = useDesktopRecentSites()
  return (
    <SiteTiles
      label='Recently visited'
      target='_blank'
      onOpen={(event, url) => {
        if (onOpenSite && !(event.metaKey || event.ctrlKey || event.shiftKey || event.button)) {
          event.preventDefault()
          onOpenSite(url)
          return
        }
        handleExternalLinkClick(event, url)
      }}
      sites={(data ?? []).map(({ hostname, insecure }) => {
        const url = `${insecure ? 'http' : 'https'}://${hostname}/`
        return { url, name: linkSiteName(url) }
      })}
    />
  )
}

interface ChromeMostVisitedProps {
  /** The Sim New Tab extension's origins, the only frames Home talks to about them. */
  origins: readonly string[]
}

/**
 * Chrome's most visited sites, on the Sim New Tab. The extension reads them only once the person
 * turns them on from its own page (Show most visited), then passes them in; Home asks for them when
 * it shows and lets go when it leaves so the extension hides Show most visited. When the extension
 * says they are on (`most-visited` in the frame's hash), their row holds its place until they
 * arrive, so the widgets below never move. A tile replaces the new tab, as Chrome's do.
 */
export function ChromeMostVisited({ origins }: ChromeMostVisitedProps) {
  const reserved = useSyncExternalStore(
    subscribeToNothing,
    () => new URLSearchParams(window.location.hash.slice(1)).has('most-visited'),
    // The hash never reaches the server, which renders no row; hydration then reads the frame's.
    () => false
  )
  const [sites, setSites] = useState<Site[] | null>(null)
  useEffect(() => {
    if (window.parent === window) return
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || !origins.includes(event.origin)) return
      const parsed = extensionToAppMessageSchema.safeParse(event.data)
      if (!parsed.success || parsed.data.type !== 'top-sites') return
      setSites(
        parsed.data.sites.map(({ url, title }) => ({
          url,
          name: title.trim() || linkSiteName(url),
        }))
      )
    }
    window.addEventListener('message', onMessage)
    const post = (type: 'top-sites-request' | 'top-sites-release') => {
      const message: AppToExtensionMessage = { channel: 'sim-extension', version: 1, type }
      for (const origin of origins) window.parent.postMessage(message, origin)
    }
    post('top-sites-request')
    return () => {
      window.removeEventListener('message', onMessage)
      post('top-sites-release')
    }
  }, [origins])
  return <SiteTiles label='Most visited' target='_top' sites={sites ?? (reserved ? null : [])} />
}

/** The frame's hash is set once, before Home loads, so there is nothing to subscribe to. */
function subscribeToNothing(): () => void {
  return () => {}
}
