'use client'

import { type ReactNode, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { Input } from '@sim/emcn/field/inputs'
import { Menu } from '@sim/emcn/menu'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { SearchField } from '@sim/emcn/search-field'
import styles from '@/app/(product)/_components/chat/panel/panels.module.css'
import type { PanelData } from '@/app/(product)/_lib/data/models/chat-panel'

interface BrowserContentProps {
  children: ReactNode
  website?: PanelData['website']
  initialAddress?: string
  showTools: boolean
}

export function BrowserContent({
  children,
  website,
  initialAddress,
  showTools,
}: BrowserContentProps) {
  const [history, setHistory] = useState(initialAddress ? ['', initialAddress] : [''])
  const [index, setIndex] = useState(initialAddress ? 1 : 0)
  const [zoom, setZoom] = useState(100)
  const [tool, setTool] = useState<'find' | 'downloads' | null>(null)
  const [query, setQuery] = useState('')
  const { copied, copy } = useClipboard()
  const pageViewport = useScrollEdges<HTMLDivElement>()
  const zoomViewport = useScrollEdges<HTMLDivElement>('horizontal')
  const address = history[index]
  const sample =
    website && address.replace(/^https?:\/\//i, '').replace(/\/$/, '') === website.address
  function zoomRow(percent: number) {
    return {
      id: `zoom-${percent}`,
      label: `${percent}%`,
      checked: zoom === percent,
      onSelect: () => setZoom(percent),
    }
  }
  function visit(value: string) {
    if (value === address) return
    setHistory([...history.slice(0, index + 1), value])
    setIndex(index + 1)
    setTool(null)
  }
  return (
    <>
      <div className={styles.browserTools} hidden={!showTools}>
        <Button
          label='Previous browser page'
          iconLeft='I093'
          disabled={index === 0}
          onClick={() => setIndex(index - 1)}
        />
        <div className={styles.forward}>
          <Button
            label='Next browser page'
            iconLeft='I093'
            disabled={index === history.length - 1}
            onClick={() => setIndex(index + 1)}
          />
        </div>
        <Button
          label='Reload page'
          iconLeft='I065'
          disabled={!address}
          onClick={() => setTool(null)}
        />
        <form
          key={address}
          onSubmit={(event) => {
            event.preventDefault()
            visit(String(new FormData(event.currentTarget).get('address') ?? '').trim())
          }}
        >
          <Input
            label='Browser address'
            name='address'
            defaultValue={address}
            placeholder='Search or enter a URL'
          />
        </form>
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
              label: 'Find on page',
              icon: 'I089',
              onSelect: () => setTool(tool === 'find' ? null : 'find'),
            },
            {
              id: 'zoom',
              label: `Zoom ${zoom}%`,
              icon: 'I089',
              children: [zoomRow(75), zoomRow(100), zoomRow(125), zoomRow(150), zoomRow(200)],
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
        <div className={styles.tool} data-type='T067'>
          {tool === 'find' ? (
            <>
              <SearchField label='Find on page' onValueChange={setQuery} />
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
            <p data-type='T067'>Page unavailable.</p>
          )}
        </div>
      ) : (
        children
      )}
    </>
  )
}
