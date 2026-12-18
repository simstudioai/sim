'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Icon } from '@sim/emcn/icon'
import { Section } from '@sim/emcn/section'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import type { AppSummary } from '@/app/(product)/_lib/integrations/connect-model'

interface ConnectSectionProps {
  title: string
  /** What the section says in place of its first row when it has none (L389). */
  empty: string
  children: ReactNode
}

/**
 * Connect's groups (L381–389): collapsible default-size Sections of two columns of activity rows,
 * whose hover surfaces reach past the text edge.
 */
function ConnectSection({ title, empty, children }: ConnectSectionProps) {
  const [open, setOpen] = useState(true)
  return (
    <PageOverflow>
      <Section
        label={title}
        size='default'
        layout='columns'
        collapse={{ open, onOpenChange: setOpen }}
        empty={empty}
      >
        {children}
      </Section>
    </PageOverflow>
  )
}

interface AppGroupProps {
  title: string
  apps: readonly AppSummary[]
  empty: string
  onNavigate: (href: string) => void
}

export function AppGroup({ title, apps, empty, onNavigate }: AppGroupProps) {
  return (
    <ConnectSection title={title} empty={empty}>
      {apps.map((app) => (
        <AppEntry key={app.id} app={app} onNavigate={onNavigate} />
      ))}
    </ConnectSection>
  )
}

interface AppEntryProps {
  app: AppSummary
  onNavigate: (href: string) => void
}

function AppEntry({ app, onNavigate }: AppEntryProps) {
  const detail =
    !app.scope && app.connected && app.credentialCount !== undefined
      ? `${app.credentialCount} connected ${app.credentialCount === 1 ? 'credential' : 'credentials'}`
      : app.description
  const leading = <BrandMark providerId={app.providerId ?? app.id} icon={app.icon} />
  if (app.requestAccess)
    return (
      <ActivityRow
        onOpen={app.requestAccess}
        leading={leading}
        title={app.name}
        detail={app.description}
        textMetadata='Restricted'
      />
    )
  return (
    <ActivityRow
      href={app.href}
      onNavigate={(event) => {
        event.preventDefault()
        onNavigate(app.href)
      }}
      leading={leading}
      title={app.name}
      detail={detail}
    />
  )
}

interface CredentialGroupProps {
  title: string
  empty: string
  /** The credentials, already filtered and sorted, each opening its app's page. */
  links: readonly AppSummary[]
  onNavigate: (href: string) => void
}

/** One group of the Credentials tab: the credentials tied to an app, or the standalone ones. */
export function CredentialGroup({ title, empty, links, onNavigate }: CredentialGroupProps) {
  return (
    <ConnectSection title={title} empty={empty}>
      {links.map((link) => (
        <AppEntry key={link.id} app={link} onNavigate={onNavigate} />
      ))}
    </ConnectSection>
  )
}

interface LiveGroupProps {
  title: string
  empty: string
  /** The kind's glyph: the slash for skills, the plug for MCP servers. */
  glyph: 'I044' | 'I126'
  /** Each row; one with `providerId` carries its app's mark in place of the kind's glyph. */
  rows: readonly {
    id: string
    name: string
    description: string
    href: string
    providerId?: string
  }[]
  onOpen: (row: { id: string; href: string }) => void
}

/** Live skills or MCP servers, with the same group and row rhythm as the apps. */
export function LiveGroup({ title, empty, glyph, rows, onOpen }: LiveGroupProps) {
  return (
    <ConnectSection title={title} empty={empty}>
      {rows.map((row) => (
        <ActivityRow
          key={row.id}
          href={row.href}
          onNavigate={(event) => {
            event.preventDefault()
            onOpen(row)
          }}
          leading={
            row.providerId ? <BrandMark providerId={row.providerId} /> : <Icon name={glyph} />
          }
          title={row.name}
          detail={row.description}
        />
      ))}
    </ConnectSection>
  )
}
