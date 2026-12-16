'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import type { IconName } from '@sim/emcn/catalog/icon-geometry'
import { SearchField } from '@sim/emcn/search-field'
import { useDesktopHost } from '@/app/(product)/_components/desktop-host/desktop-host'
import styles from '@/app/(product)/_components/settings-navigation/settings-navigation.module.css'
import type { SettingsNavGroup } from '@/app/(product)/_lib/data/models/shell'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { plural } from '@/app/(product)/_lib/shared/plural'
import { searchSettings } from '@/app/(product)/_lib/shared/settings-search'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

interface SettingsNavigationProps {
  section?: string
  /** The viewer's gated sections. Absent means the static fixture list. */
  groups?: readonly SettingsNavGroup[]
}

export function SettingsNavigation({ section = 'general', groups = [] }: SettingsNavigationProps) {
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const [query, setQuery] = useState('')
  const desktop = useDesktopHost()
  const filter = query.trim().toLowerCase()
  const sectionHref = (item: SettingsNavGroup['items'][number]) =>
    item.href ?? hrefFor(surfaceHref(scope, `/settings/${item.key}`))
  const visible = groups
    .map((entry) => ({
      label: entry.label,
      items: entry.items.filter((item) => !item.desktop || desktop),
    }))
    .filter((entry) => entry.items.length > 0)
  const found = searchSettings(
    query,
    visible.flatMap((entry) => entry.items.map((item) => ({ ...item, href: sectionHref(item) })))
  )
  const count = found.reduce((total, entry) => total + entry.results.length, 0)
  function group(
    label: string,
    items: readonly {
      key: string
      label: string
      href: string
      icon: IconName
      selected: boolean
    }[]
  ) {
    return (
      <div className={styles.group} key={label}>
        <h2 className={styles.navHeading} data-type='T052'>
          {label}
        </h2>
        {items.map((entry) => (
          <Button
            width='full'
            key={entry.key}
            selected={entry.selected}
            href={entry.href}
            iconLeft={entry.icon}
          >
            {entry.label}
          </Button>
        ))}
      </div>
    )
  }
  return (
    <nav aria-label='Settings' className={styles.navigation}>
      <SearchField
        label='Search settings'
        variant='sidebar'
        placeholder='Search settings…'
        shortcut='/'
        onValueChange={setQuery}
      />
      {filter ? (
        count ? (
          <>
            <p className={styles.navHeading} role='status' data-type='T052'>
              {plural(count, 'result')}
            </p>
            {found.map((entry) =>
              group(
                entry.title,
                entry.results.map((result) => ({
                  key: result.id,
                  label: result.label,
                  href: result.href,
                  icon: entry.icon,
                  selected: false,
                }))
              )
            )}
          </>
        ) : (
          <div className={styles.result} role='status'>
            <strong data-type='T043'>No matching settings</strong>
            <p data-type='T043'>Try another search or clear the field.</p>
          </div>
        )
      ) : (
        visible.map((entry) =>
          group(
            entry.label,
            entry.items.map((item) => ({
              key: item.key,
              label: item.title,
              href: sectionHref(item),
              icon: item.icon,
              selected: section === item.key,
            }))
          )
        )
      )}
    </nav>
  )
}
