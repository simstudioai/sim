import { describe, expect, it } from 'vitest'
import {
  getReplacedSubscriptionSecrets,
  getSubscriptionScope,
} from '@/lib/webhooks/provider-subscriptions'
import { gitlabHandler } from '@/lib/webhooks/providers/gitlab'
import { linearHandler } from '@/lib/webhooks/providers/linear'

/** Security boundary: which secrets may outlive the registration they belong to. */
describe('getReplacedSubscriptionSecrets', () => {
  const subscriptionScope = 'same-scope'
  const issued = {
    triggerId: 'linear_issue_created_v2',
    webhookSecret: 'issued',
    subscriptionScope,
  }
  const typed = { triggerId: 'linear_issue_created', webhookSecret: 'typed', subscriptionScope }

  it('keeps only the secret the provider issued', () => {
    expect(getReplacedSubscriptionSecrets('linear', issued, issued)).toEqual({
      webhookSecret: 'issued',
    })
  })

  it.each([
    ['a secret the user typed and then changed', typed, { ...typed, webhookSecret: 'typed-2' }],
    ['an issued secret when the user takes over with their own', issued, typed],
    ['a typed secret when the trigger becomes automatic', typed, issued],
    ['a registration that had no secret', { ...issued, webhookSecret: undefined }, issued],
    [
      'a registration made before scopes were recorded',
      { ...issued, subscriptionScope: undefined },
      { ...issued, subscriptionScope: undefined },
    ],
  ])('drops %s', (_label, replaced, next) => {
    expect(getReplacedSubscriptionSecrets('linear', replaced, next)).toBeNull()
  })

  it.each([
    ['linear', { teamId: 'team-1' }, { teamId: 'team-2' }],
    ['linear', { teamId: 'team-1' }, {}],
    ['linear', { apiKey: 'key' }, { apiKey: 'other-account' }],
    ['gitlab', { projectId: '1' }, { projectId: '2' }],
    ['gitlab', { projectId: '1' }, { projectId: '1', host: 'gitlab.test' }],
    ['fivetran', { triggerGroupId: 'a' }, { triggerGroupId: 'b' }],
    ['fivetran', { apiKey: 'key' }, { apiKey: 'other-account' }],
  ])(
    'drops a %s secret once the subscription watches something else',
    (provider, before, after) => {
      const created = (settings: Record<string, string>) => ({
        ...issued,
        subscriptionScope: getSubscriptionScope(provider, settings),
      })
      const secrets = (next: Record<string, string>) =>
        getReplacedSubscriptionSecrets(provider, created(before), created(next))
      expect(secrets(after)).toBeNull()
      expect(secrets({ ...before, triggerId: 'other_v2' })).toEqual({ webhookSecret: 'issued' })
    }
  )

  it('drops the secret of a provider whose ids name deliveries, not events', () => {
    const config = { ...issued, triggerId: 'vercel_deployment_created' }
    expect(getReplacedSubscriptionSecrets('vercel', config, config)).toBeNull()
  })
})

/** Two events given one id while both subscriptions are live would lose the second. */
describe('handover event ids', () => {
  const push = { object_kind: 'push', project: { id: 1 }, ref: 'refs/heads/main' }
  const issue = {
    type: 'Issue',
    action: 'update',
    data: { id: 'issue-1', updatedAt: '2026-01-01T00:00:00.000Z' },
  }

  it.each([
    [
      'GitLab pushes back to a commit',
      gitlabHandler,
      { ...push, before: '0', checkout_sha: 'a' },
      { ...push, before: 'b', checkout_sha: 'a' },
    ],
    [
      'GitLab issue actions in one second',
      gitlabHandler,
      { object_kind: 'issue', object_attributes: { id: 1, action: 'open', updated_at: 't' } },
      { object_kind: 'issue', object_attributes: { id: 1, action: 'update', updated_at: 't' } },
    ],
    [
      'Linear updates that leave updatedAt alone',
      linearHandler,
      { ...issue, updatedFrom: { title: 'First' } },
      { ...issue, updatedFrom: { title: 'Second' } },
    ],
  ])('tell apart %s', (_label, handler, first, second) => {
    const { getEventId } = handler.subscriptionHandover ?? {}
    expect(getEventId?.(first)).toBeTruthy()
    expect(getEventId?.(first)).not.toBe(getEventId?.(second))
  })

  it('match in both copies of a Linear event, which differ in webhook and times', () => {
    const { getEventId } = linearHandler.subscriptionHandover ?? {}
    expect(
      getEventId?.({ ...issue, webhookId: 'old', webhookTimestamp: 1, createdAt: 'first' })
    ).toBe(getEventId?.({ ...issue, webhookId: 'new', webhookTimestamp: 2, createdAt: 'second' }))
  })
})
