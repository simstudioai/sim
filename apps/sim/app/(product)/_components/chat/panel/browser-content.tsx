'use client'

import { type ReactNode, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { Menu } from '@sim/emcn/menu'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { SearchField } from '@sim/emcn/search-field'
import { AddressBar } from '@/app/(product)/_components/chat/panel/address-bar'
import styles from '@/app/(product)/_components/chat/panel/panels.module.css'
import type { PanelData } from '@/app/(product)/_lib/data/models/chat-panel'

interface BrowserContentProps {
  /** The new page, which opens what it is given as this browser's next page. */
  children: (visit: (address: string) => void) => ReactNode
  website?: PanelData['website']
  initialAddress?: string
  /** The panel's recent website addresses, which the address bar suggests. */
  recentLinks: readonly string[]
  showTools: boolean
}

/** The page zoom steps, as a browser's zoom in and out move through them. */
const ZOOM_STEPS = [75, 100, 125, 150, 200] as const

export function BrowserContent({
  children,
  website,
  initialAddress,
  recentLinks,
  showTools,
}: BrowserContentProps) {
  const [history, setHistory] = useState(initialAddress ? ['', initialAddress] : [''])
  const [index, setIndex] = useState(initialAddress ? 1 : 0)
  const [zoom, setZoom] = useState<(typeof ZOOM_STEPS)[number]>(100)
  const [tool, setTool] = useState<'find' | 'downloads' | null>(null)
  const [query, setQuery] = useState('')
  const { copied, copy } = useClipboard()
  const pageViewport = useScrollEdges<HTMLDivElement>()
  const zoomViewport = useScrollEdges<HTMLDivElement>('horizontal')
  const address = history[index]
  const links = [
    ...new Set([...[...history].reverse(), ...recentLinks, ...(website ? [website.address] : [])]),
  ].filter(Boolean)
  const step = ZOOM_STEPS.indexOf(zoom)
  const sample =
    website && address.replace(/^https?:\/\//i, '').replace(/\/$/, '') === website.address
  function visit(value: string) {
    if (value === address) return
    setHistory([...history.slice(0, index + 1), value])
    setIndex(index + 1)
    setTool(null)
  }
  return (
    <>
      {/* A new page's own search takes an address, as Codex's does, so the bar waits for a page. */}
      <div className={styles.browserTools} hidden={!showTools || !address}>
        <Button
          label='Previous browser page'
          iconLeft='I093'
          disabled={index === 0}
          onClick={() => setIndex(index - 1)}
        />
        <Button
          label='Next browser page'
          iconLeft='arrow-right'
          disabled={index === history.length - 1}
          onClick={() => setIndex(index + 1)}
        />
        <Button
          label='Reload page'
          iconLeft='I065'
          disabled={!address}
          onClick={() => setTool(null)}
        />
        <AddressBar key={address} address={address} links={links} onVisit={visit} />
        <Menu
          label='Browser actions'
          icon='I108'
          align='end'
          actions={[
            {
              id: 'copy',
              label: copied ? 'Copied' : 'Copy link',
              icon: copied ? 'I072' : 'I006',
              disabled: !address,
              onSelect: () => void copy(address),
            },
            { id: 'open', label: 'Open in default browser', icon: 'I030', disabled: true },
            {
              id: 'find',
              label: 'Find in page',
              icon: 'I089',
              onSelect: () => setTool(tool === 'find' ? null : 'find'),
            },
            {
              id: 'zoom-in',
              label: 'Zoom in',
              icon: 'zoom',
              separatorBefore: true,
              disabled: !address || step === ZOOM_STEPS.length - 1,
              onSelect: () => setZoom(ZOOM_STEPS[step + 1] ?? zoom),
            },
            {
              id: 'zoom-out',
              label: 'Zoom out',
              icon: 'zoom-out',
              disabled: !address || step === 0,
              onSelect: () => setZoom(ZOOM_STEPS[step - 1] ?? zoom),
            },
            {
              id: 'zoom-reset',
              label: 'Actual size',
              icon: 'I055',
              disabled: !address || zoom === 100,
              onSelect: () => setZoom(100),
            },
            {
              id: 'downloads',
              label: 'Downloads',
              icon: 'I049',
              separatorBefore: true,
              onSelect: () => setTool(tool === 'downloads' ? null : 'downloads'),
            },
          ]}
        />
      </div>
      {showTools && tool && (
        <div className={styles.tool} data-type='T043'>
          {tool === 'find' ? (
            <>
              <SearchField label='Find in page' onValueChange={setQuery} />
              {query && (
                <output>
                  {sample && website.name.toLowerCase().includes(query.toLowerCase())
                    ? '1 match'
                    : 'No matches'}
                </output>
              )}
            </>
          ) : (
            <span>No downloads</span>
          )}
          <Button label='Close browser tool' iconLeft='I105' onClick={() => setTool(null)} />
        </div>
      )}
      {address ? (
        <div ref={pageViewport} className={styles.website} data-zoom={zoom}>
          {sample ? (
            <div ref={zoomViewport} className={styles.zoomViewport}>
              <img src={website.image} alt={`${website.name} homepage`} />
            </div>
          ) : (
            <p data-type='T043'>Page unavailable.</p>
          )}
        </div>
      ) : (
        children(visit)
      )}
    </>
  )
}
