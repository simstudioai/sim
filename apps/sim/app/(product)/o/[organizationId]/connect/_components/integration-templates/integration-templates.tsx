'use client'

import { ActivityRow } from '@sim/emcn/activity-row'
import { Icon } from '@sim/emcn/icon'
import { Section } from '@sim/emcn/section'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { useHomePrompt } from '@/app/(product)/_components/session/composer-host'
import type { IntegrationCatalogEntry } from '@/app/(product)/_lib/integrations/catalog-model'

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
