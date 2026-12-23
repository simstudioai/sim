import { HumanlessIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'

export const HumanlessBlock: BlockConfig = {
  type: 'humanless',
  name: 'Humanless',
  description: 'Check agent identities or create a temporary inbox',
  longDescription:
    'Check email, SMS and TOTP channels, expiry, pause status and owner approval before an agent runs. Create a temporary email identity for a new task.',
  docsLink: 'https://docs.sim.ai/integrations/humanless',
  category: 'tools',
  integrationType: IntegrationType.DevOps,
  bgColor: '#F7F8F8',
  icon: HumanlessIcon,
  authMode: AuthMode.ApiKey,
  canvasPresentation: {
    defaultTitle: 'Humanless',
    sentences: {
      byOperation: {
        create_inbox: ['Create a test inbox'],
        get_inbox: [{ text: 'Check identity', field: 'identityId', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      required: true,
      value: () => 'create_inbox',
      options: [
        { label: 'Create Inbox', id: 'create_inbox' },
        { label: 'Get Identity Status', id: 'get_inbox' },
      ],
    },
    {
      id: 'credential',
      title: 'Humanless Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      serviceId: 'humanless',
      credentialKind: 'service-account',
      required: true,
    },
    {
      id: 'identityId',
      title: 'Identity ID',
      type: 'short-input',
      placeholder: 'Humanless identity UUID',
      required: true,
      condition: { field: 'operation', value: 'get_inbox' },
    },
  ],
  tools: {
    access: ['humanless_create_inbox', 'humanless_get_inbox'],
    config: {
      tool: (params) =>
        params.operation === 'get_inbox' ? 'humanless_get_inbox' : 'humanless_create_inbox',
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Identity operation' },
    oauthCredential: { type: 'string', description: 'Saved Humanless API key' },
    identityId: { type: 'string', description: 'Identity UUID' },
  },
  outputs: {
    hasEmail: { type: 'boolean', description: 'Email channel enabled' },
    hasSms: { type: 'boolean', description: 'SMS channel enabled' },
    hasTotp: { type: 'boolean', description: 'TOTP channel enabled' },
    paused: { type: 'boolean', description: 'Identity reported as paused' },
    requiresApproval: {
      type: 'boolean',
      description: 'Owner approval required for incoming codes, or null if unknown',
    },
    identityId: { type: 'string', description: 'Created inbox UUID' },
    email: { type: 'string', description: 'Test address' },
    status: { type: 'string', description: 'Identity status' },
    expiresAt: { type: 'string', description: 'Identity expiration time' },
  },
}

export const HumanlessBlockMeta = {
  tags: ['automation', 'monitoring'],
  url: 'https://usehumanless.com',
} as const satisfies BlockMeta
