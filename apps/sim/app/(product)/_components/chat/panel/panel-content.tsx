'use client'

import { useState } from 'react'
import { ScrollArea } from '@sim/emcn/scroll-area'
import { RecentItems } from '@sim/emcn-platform/recent-items'
import { BrowserContent } from '@/app/(product)/_components/chat/panel/browser-content'
import type { PanelDestination } from '@/app/(product)/_components/chat/panel/chat-panels'
import { PanelLauncher } from '@/app/(product)/_components/chat/panel/panel-launcher'
import styles from '@/app/(product)/_components/chat/panel/panels.module.css'
import type { PanelData, PanelRecent } from '@/app/(product)/_lib/data/models/chat-panel'
import { formatRelativeTime } from '@/app/(product)/_lib/shared/time'

interface PanelContentProps {
  view: PanelDestination
  resource?: PanelRecent
  desktop: boolean
  data: PanelData | null
  recents: PanelRecent[]
  workspaces: readonly { id: string; name: string }[]
  onVisit: (view: PanelDestination) => void
  onRecent: (item: PanelRecent) => void
  onRemove: (id: string) => void
}

export function PanelContent({
  view,
  resource,
  desktop,
  data,
  recents,
  workspaces,
  onVisit,
  onRecent,
  onRemove,
}: PanelContentProps) {
  const [query, setQuery] = useState('')
  if (view === 'terminal')
    return (
      <div className={styles.document}>
        <ScrollArea label='Terminal history' startAtEnd>
          <pre className={styles.transcript} data-type='T007'>
            {data?.terminal ?? '$'}
          </pre>
        </ScrollArea>
      </div>
    )
  if (view === 'file' && data)
    return (
      <div className={styles.document}>
        <ScrollArea label='File contents'>
          <article className={styles.article}>
            <div>
              <h2 data-type='T076'>{data.file.title}</h2>
              <p data-type='T052'>Updated {formatRelativeTime(data.file.updatedAt, data.asOf)}</p>
            </div>
            <dl>
              {data.file.properties.map((field) => (
                <div key={field.label}>
                  <dt data-type='T052'>{field.label}</dt>
                  <dd data-type='T043'>{field.value}</dd>
                </div>
              ))}
            </dl>
            {data.file.sections.map((section) => (
              <section key={section.title}>
                <h3 data-type='T043'>{section.title}</h3>
                <p data-type='T043'>{section.text}</p>
              </section>
            ))}
          </article>
        </ScrollArea>
      </div>
    )
  const needle = query.trim().toLowerCase()
  // The fixture has no server search, so a new tab searches the recents it lists.
  const found = recents.flatMap((item) =>
    item.destination !== 'workspace' && item.label.toLowerCase().includes(needle)
      ? [{ key: item.id, name: item.label, icon: item.icon, detail: item.address }]
      : []
  )
  const contents = (visit?: (address: string) => void) => (
    <PanelLauncher
      recents={
        recents.length > 0 && (
          <RecentItems
            label='Recents'
            items={recents}
            onSelect={(id) => {
              const item = recents.find((row) => row.id === id)
              if (item) onRecent(item)
            }}
            onRemove={onRemove}
          />
        )
      }
      workspaces={workspaces}
      search={{
        query,
        onQueryChange: setQuery,
        matches: needle ? (found.length ? [{ group: 'Recents', items: found }] : []) : undefined,
        onSelect: (key) => {
          const item = recents.find((row) => row.id === key)
          if (item) onRecent(item)
        },
        onVisit: visit,
      }}
      onTerminal={desktop ? () => onVisit('terminal') : undefined}
    />
  )
  if (desktop || view === 'website')
    return (
      <BrowserContent
        key={resource?.id ?? 'launcher'}
        showTools={desktop}
        website={data?.website}
        initialAddress={resource?.address}
        recentLinks={recents.flatMap((item) =>
          item.destination === 'website' && item.address ? [item.address] : []
        )}
      >
        {(visit) => contents(desktop ? visit : undefined)}
      </BrowserContent>
    )
  return contents()
}
