'use client'

import { CopyButton } from '@sim/emcn/button/copy-button'
import { CopyField } from '@sim/emcn/field/value-fields'
import { Select } from '@sim/emcn/select'
import { useQueryStates } from 'nuqs'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import {
  FieldStack,
  Preformatted,
  SectionStack,
  SectionToolbar,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import {
  allowedSearchMcpClients,
  getSearchMcpUrl,
  type SearchMcpClient,
} from '@/app/(product)/_lib/data/search-mcp'
import { ExternalLink } from '@/app/(product)/o/[organizationId]/settings/_components/section-parts/external-link'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'
import {
  searchMcpParsers,
  searchMcpUrlKeys,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/search-mcp/search-params'

interface ConnectionInstructionsProps {
  endpoint: string
  client: SearchMcpClient
}

function ConnectionInstructions({ endpoint, client }: ConnectionInstructionsProps) {
  if (client.config) {
    const configuration = JSON.stringify(client.config(endpoint), null, 2)
    return (
      <FieldStack>
        <SettingsRow label='Configuration' description={client.hint}>
          <CopyButton label='Copy configuration' text={configuration} />
        </SettingsRow>
        <Preformatted>{configuration}</Preformatted>
      </FieldStack>
    )
  }
  if (client.command) {
    const quotedEndpoint = `'${endpoint.replace(/'/g, "'\\''")}'`
    return (
      <CopyField
        label='Terminal command'
        value={client.command(quotedEndpoint)}
        hint={client.hint}
      />
    )
  }
  return <CopyField label='Server URL' value={endpoint} hint={client.hint} />
}

export default function SearchMcpSection({ organization }: SettingsSectionProps) {
  const [{ client: clientId }, setParams] = useQueryStates(searchMcpParsers, searchMcpUrlKeys)
  const clients = allowedSearchMcpClients(organization.viewer.allowedOAuthApps)
  const client = clients.find((item) => item.value === clientId) ?? clients[0]
  const endpoint = getSearchMcpUrl(organization.organization.id)
  return (
    <SectionStack>
      <SettingsPageHeader />
      <SectionToolbar>
        <ExternalLink href='https://docs.sim.ai/search/mcp' label='Docs' />
      </SectionToolbar>
      {organization.viewer.canUseSearchMcp && client ? (
        <SettingsSection title='Connection'>
          <SettingsRow label='App' description='Select the app to connect' field>
            <Select
              label='MCP app'
              value={client.value}
              options={clients.map(({ value, label }) => ({ value, label }))}
              onValueChange={(value) => void setParams({ client: value })}
            />
          </SettingsRow>
          <ConnectionInstructions key={client.value} client={client} endpoint={endpoint} />
        </SettingsSection>
      ) : (
        <SettingsList
          title='Connection'
          empty={
            organization.viewer.canUseSearchMcp
              ? {
                  title: 'Your organization’s policy allows none of these apps',
                  description: 'Contact an organization admin to allow one',
                }
              : {
                  title: 'Your organization’s policy disables Sim Search MCP access',
                  description: 'Contact an organization admin to enable it',
                }
          }
        />
      )}
    </SectionStack>
  )
}
