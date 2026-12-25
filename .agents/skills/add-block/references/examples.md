# Worked examples

## Complete Example

The block config only. The same file must also export `ServiceBlockMeta` (SKILL.md step 7),
or `check-block-registry` fails a visible integration block with no BlockMeta.

```typescript
import { ServiceIcon } from '@/components/icons'
import type { BlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { getScopesForService } from '@/lib/oauth/utils'

export const ServiceBlock: BlockConfig = {
  type: 'service',
  name: 'Service',
  description: 'Integrate with Service API',
  longDescription: 'Full description for documentation...',
  docsLink: 'https://docs.sim.ai/integrations/service',
  category: 'tools',
  integrationType: IntegrationType.DevOps,
  bgColor: '#FF6B6B',
  icon: ServiceIcon,
  authMode: AuthMode.OAuth,

  // Sentence rules: apps/sim/blocks/AGENTS.md → "Canvas sentences"
  canvasPresentation: {
    defaultTitle: 'Create Resource',
    sentences: {
      byOperation: {
        service_create: [{ text: 'Create resource', field: 'name', core: true }],
        service_read: [{ text: 'Read resource', field: 'resourceId', core: true }],
        service_update: [{ text: 'Update resource', field: 'resourceId', core: true }],
        service_delete: [{ text: 'Delete resource', field: 'resourceId', core: true }],
      },
    },
  },

  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Create', id: 'service_create' },
        { label: 'Read', id: 'service_read' },
        { label: 'Update', id: 'service_update' },
        { label: 'Delete', id: 'service_delete' },
      ],
      value: () => 'service_create',
    },
    {
      id: 'credential',
      title: 'Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      serviceId: 'service',
      requiredScopes: getScopesForService('service'),
      placeholder: 'Select account',
      required: true,
    },
    {
      id: 'resourceId',
      title: 'Resource ID',
      type: 'short-input',
      placeholder: 'Enter resource ID',
      condition: { field: 'operation', value: ['service_read', 'service_update', 'service_delete'] },
      required: { field: 'operation', value: ['service_read', 'service_update', 'service_delete'] },
    },
    {
      id: 'name',
      title: 'Name',
      type: 'short-input',
      placeholder: 'Resource name',
      condition: { field: 'operation', value: ['service_create', 'service_update'] },
      required: { field: 'operation', value: 'service_create' },
    },
  ],

  tools: {
    access: ['service_create', 'service_read', 'service_update', 'service_delete'],
    config: {
      tool: (params) => params.operation,
    },
  },

  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Service access token' },
    resourceId: { type: 'string', description: 'Resource ID' },
    name: { type: 'string', description: 'Resource name' },
  },

  outputs: {
    id: { type: 'string', description: 'Resource ID' },
    name: { type: 'string', description: 'Resource name' },
    createdAt: { type: 'string', description: 'Creation timestamp' },
  },
}
```

## Connecting Blocks with Triggers

```typescript
import { getTrigger } from '@/triggers'

export const ServiceBlock: BlockConfig = {
  // ... basic config ...

  triggers: {
    enabled: true,
    available: ['service_event_a', 'service_event_b', 'service_webhook'],
  },

  subBlocks: [
    // Tool subBlocks first...
    { id: 'operation', /* ... */ },

    // Then spread trigger subBlocks
    ...getTrigger('service_event_a').subBlocks,
    ...getTrigger('service_event_b').subBlocks,
    ...getTrigger('service_webhook').subBlocks,
  ],
}
```
