'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Icon } from '@sim/emcn/icon'
import { Section } from '@sim/emcn/section'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import type {
  AppSummary,
  IntegrationResource,
} from '@/app/(product)/_lib/integrations/center-model'
import { credentialDescription } from '@/app/(product)/_lib/integrations/credential-display'
import { peopleSummary } from '@/app/(product)/_lib/integrations/people-summary'
import { compareText } from '@/app/(product)/_lib/shared/time'
import { IntegrationUsageText } from '@/app/(product)/o/[organizationId]/integrations/_components/integration-usage/integration-usage'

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
  const usage =
    !app.scope && !app.connected && (app.people?.length ?? 0) >= 2
      ? peopleSummary(app.people ?? [], app.peopleTotal)
      : undefined
  const detail =
    !app.scope && app.connected && app.credentialCount !== undefined
      ? `${app.credentialCount} connected ${app.credentialCount === 1 ? 'credential' : 'credentials'}`
      : usage
        ? `Used by ${usage.label}`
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
      detailContent={
        usage ? (
          <IntegrationUsageText people={app.people ?? []} total={app.peopleTotal} />
        ) : undefined
      }
    />
  )
}

interface ResourceGroupProps {
  title: string
  empty: string
  resources: readonly IntegrationResource[]
  links?: readonly AppSummary[]
  order: 'asc' | 'desc'
  onNavigate: (href: string) => void
  onOpen: (resource: IntegrationResource) => void
  resourceHref: (resource: IntegrationResource) => string
}

export function ResourceGroup({
  title,
  empty,
  resources,
  links = [],
  order,
  onNavigate,
  onOpen,
  resourceHref,
}: ResourceGroupProps) {
  const entries = [...resources, ...links].sort(
    (a, b) => (order === 'asc' ? 1 : -1) * compareText(a.name, b.name)
  )
  return (
    <ConnectSection title={title} empty={empty}>
      {entries.map((resource) =>
        'kind' in resource ? (
          resource.kind === 'credential' ? (
            <ActivityRow
              key={resource.id}
              leading={
                resource.appId ? <BrandMark providerId={resource.appId} /> : <Icon name='I137' />
              }
              title={resource.name}
              detail={credentialDescription(resource)}
              onOpen={() => onOpen(resource)}
            />
          ) : (
            <ActivityRow
              key={resource.id}
              href={resourceHref(resource)}
              onNavigate={(event) => {
                event.preventDefault()
                onOpen(resource)
              }}
              leading={<Icon name={resource.kind === 'skill' ? 'I044' : 'I126'} />}
              title={resource.name}
              detail={resource.description}
            />
          )
        ) : (
          <AppEntry key={resource.id} app={resource} onNavigate={onNavigate} />
        )
      )}
    </ConnectSection>
  )
}

interface LiveGroupProps {
  title: string
  empty: string
  /** The kind's glyph: the slash for skills, the plug for MCP servers. */
  glyph: 'I044' | 'I126'
  rows: readonly { id: string; name: string; description: string; href: string }[]
  onOpen: (row: { id: string; href: string }) => void
}

/** Live skills or MCP servers, with the same group and row rhythm as the library's resources. */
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
          leading={<Icon name={glyph} />}
          title={row.name}
          detail={row.description}
        />
      ))}
    </ConnectSection>
  )
}
