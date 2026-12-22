import { HumanlessIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'

export const HumanlessBlock: BlockConfig = {
  type: 'humanless',
  name: 'Humanless',
  description: 'Create a test email inbox or check its status',
  longDescription:
    'Give each staging test its own email address. Create a one-hour Humanless inbox and check its status before reusing it.',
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
        get_inbox: [{ text: 'Check inbox', field: 'identityId', core: true }],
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
        { label: 'Get Inbox Status', id: 'get_inbox' },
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
      placeholder: 'Inbox UUID from Create Inbox',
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
    operation: { type: 'string', description: 'Inbox operation' },
    oauthCredential: { type: 'string', description: 'Saved Humanless API key' },
    identityId: { type: 'string', description: 'Inbox UUID' },
  },
  outputs: {
    identityId: { type: 'string', description: 'Created inbox UUID' },
    email: { type: 'string', description: 'Test address' },
    status: { type: 'string', description: 'Inbox status' },
    expiresAt: { type: 'string', description: 'Inbox expiration time' },
  },
}

export const HumanlessBlockMeta = {
  tags: ['automation', 'monitoring'],
  url: 'https://usehumanless.com',
} as const satisfies BlockMeta
