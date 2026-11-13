'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Icon } from '@sim/emcn/icon'
import { Section } from '@sim/emcn/section'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { useHomePrompt } from '@/app/(product)/_components/session/composer-host'
import type { IntegrationCatalogEntry } from '@/app/(product)/_lib/integrations/catalog-model'
import type {
  IntegrationCenterData,
  IntegrationResource,
} from '@/app/(product)/_lib/integrations/center-model'
import { ResourceEditor } from '@/app/(product)/o/[organizationId]/integrations/_components/resource-editor/resource-editor'

type CatalogSkill = IntegrationCatalogEntry['skills'][number]

interface IntegrationCapabilitiesProps {
  catalog: IntegrationCatalogEntry
  providerId: string
  data: IntegrationCenterData
  onSave: (resource: IntegrationResource) => void
  onRemove: (id: string) => void
}

export function IntegrationCapabilities({
  catalog,
  providerId,
  data,
  onSave,
  onRemove,
}: IntegrationCapabilitiesProps) {
  const [skill, setSkill] = useState<CatalogSkill | null>(null)
  const installed = new Map(
    data.resources.flatMap((resource) =>
      resource.kind === 'skill' && resource.source?.providerId === providerId
        ? [[resource.source.name, resource] as const]
        : []
    )
  )
  const selected = skill ? installed.get(skill.name) : undefined
  return (
    <>
      <PageOverflow>
        <Section label='Skills' size='default' empty='No skills yet'>
          {catalog.skills.map((entry) => (
            <ActivityRow
              key={entry.name}
              leading={<Icon name='I044' />}
              title={entry.name}
              detail={entry.description}
              textMetadata={installed.has(entry.name) ? 'Added' : undefined}
              onOpen={() => setSkill(entry)}
            />
          ))}
        </Section>
      </PageOverflow>
      <IntegrationTemplates providerId={providerId} templates={catalog.templates} />
      {skill && (
        <ResourceEditor
          key={selected?.id ?? skill.name}
          kind='skill'
          resource={selected}
          data={data}
          skillDefaults={{
            name: skill.name,
            description: skill.description,
            instructions: skill.content,
            source: { providerId, name: skill.name },
          }}
          createLabel='Add to skills'
          deleteLabel='Remove from skills'
          onSave={onSave}
          onClose={() => setSkill(null)}
          onDelete={selected ? () => onRemove(selected.id) : undefined}
        />
      )}
    </>
  )
}

interface IntegrationTemplatesProps {
  /** The app whose page lists the templates. */
  providerId: string
  templates: IntegrationCatalogEntry['templates']
}

/**
 * An app's agent templates (L415–419): only those using at most one other app, each marked with that
 * other app's icon, or this app's own when it uses no other. Choosing one opens its prompt in the
 * Home draft.
 */
export function IntegrationTemplates({ providerId, templates }: IntegrationTemplatesProps) {
  const preparePrompt = useHomePrompt()
  const fitting = templates.filter((entry) => entry.integrations.length <= 2)
  return (
    <PageOverflow>
      <Section label='Agent templates' size='default' empty='No agent templates yet'>
        {fitting.map((entry) => {
          const mark =
            entry.integrations.find((integration) => integration.id !== providerId)?.id ??
            providerId
          return (
            <ActivityRow
              key={`${entry.title}:${entry.prompt}`}
              title={entry.title}
              detail={entry.prompt}
              leading={<Icon providerId={mark} />}
              disabled={!preparePrompt}
              onOpen={() => preparePrompt?.(entry.prompt)}
            />
          )
        })}
      </Section>
    </PageOverflow>
  )
}
