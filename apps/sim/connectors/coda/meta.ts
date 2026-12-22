import { CodaIcon } from '@/components/icons'
import type { ConnectorMeta } from '@/connectors/types'

export const codaConnectorMeta: ConnectorMeta = {
  id: 'coda',
  name: 'Coda',
  description: 'Sync Coda pages and tables',
  version: '1.0.0',
  icon: CodaIcon,
  search: true,
  searchDocsUrl: 'https://docs.sim.ai/search/coda',
  supportedAccessModes: ['admin', 'workspace'],
  auth: {
    mode: 'oauth',
    provider: 'coda',
    requiredScopes: [],
    adminCredentialType: 'service_account',
  },
  mirrorsSourceAcls: true,
  adminSetupHint:
    'Use a Coda API token that can read the documents and who they are shared with. Organization-wide discovery needs an Enterprise org-admin token and organization ID.',
  rehydrateOnFullSync: true,
  configFields: [
    {
      id: 'docSelector',
      title: 'Documents',
      type: 'selector',
      selectorKey: 'coda.docs',
      canonicalParamId: 'docIds',
      mode: 'basic',
      multi: true,
      required: false,
      placeholder: 'All accessible, previously opened documents',
    },
    {
      id: 'docIds',
      title: 'Document IDs',
      type: 'short-input',
      canonicalParamId: 'docIds',
      mode: 'advanced',
      multi: true,
      required: false,
      placeholder: 'Leave empty to discover documents',
      description: 'Explicit IDs also include accessible documents the token owner has not opened.',
    },
    {
      id: 'organizationId',
      title: 'Enterprise organization ID',
      type: 'short-input',
      showInAdminModeOnly: true,
      required: false,
      placeholder: 'org-…',
      description:
        'Requires a Coda Enterprise organization administrator. Enables organization-wide page indexing and directory permissions. Leave empty for token-accessible pages and tables with direct email shares.',
    },
  ],
  tagDefinitions: [
    { id: 'document', displayName: 'Document', fieldType: 'text' },
    { id: 'resourceType', displayName: 'Resource Type', fieldType: 'text' },
    { id: 'lastModified', displayName: 'Last Modified', fieldType: 'date' },
  ],
}
