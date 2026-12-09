import { describe, expect, it } from 'vitest'
import { createWebhookExecutionPrincipal } from '@/lib/webhooks/execution-principal'

describe('webhook execution principals', () => {
  it('rejects an external actor from another provider', () => {
    expect(() =>
      createWebhookExecutionPrincipal({
        webhookId: 'webhook-1',
        workflowId: 'workflow-1',
        workspaceId: 'workspace-1',
        provider: 'generic',
        subject: {
          kind: 'external_user',
          provider: 'slack',
          tenantId: 'tenant-1',
          subjectId: 'subject-1',
        },
      })
    ).toThrow('Webhook execution subject provider must match the webhook provider')
  })
})
