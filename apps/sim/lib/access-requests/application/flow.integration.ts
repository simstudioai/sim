import { AuditAction, recordAudit } from '@sim/audit'
import type { OrganizationApiKeyPrincipal, SessionPrincipal } from '@sim/auth/principal'
import type { OrganizationApiKeyScope } from '@sim/db/organization-api-key-scopes'
import * as schema from '@sim/db/schema'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { createDelegatedPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbOrTx } from '@/lib/db/types'

const { select, selectDistinctOn, transaction, catalogReads } = vi.hoisted(() => ({
  select: vi.fn(),
  selectDistinctOn: vi.fn(),
  transaction: vi.fn(),
  catalogReads: vi.fn(),
}))
vi.mock('@/lib/core/config/env-flags', async () => (await import('@sim/testing')).envFlagsMock)
vi.mock('@sim/db', async () => ({
  ...(await import('@sim/db/schema')),
  db: { select, selectDistinctOn, transaction },
  dbReplica: { select },
}))
vi.mock('@/lib/access-requests/catalog', async (original) => {
  const catalog = await original<typeof import('@/lib/access-requests/catalog')>()
  return {
    ...catalog,
    loadAccessRequestCatalog: (...args: Parameters<typeof catalog.loadAccessRequestCatalog>) => {
      catalogReads(...args)
      return catalog.loadAccessRequestCatalog(...args)
    },
  }
})
vi.mock('@sim/audit', async (original) => ({
  ...(await original<typeof import('@sim/audit')>()),
  recordAudit: vi.fn(),
}))

import {
  cancelAccessRequest,
  createAccessRequest,
  discoverAccessRequests,
  listMyAccessRequests,
  listOrganizationAccessRequests,
  updateAccessRequestSettings,
} from '@/lib/access-requests/application/requests'
import {
  previewAccessRequest,
  resolveAccessRequest,
} from '@/lib/access-requests/application/review'
import {
  PERMISSION_ACCESS_REQUEST_CREATED_EVENT,
  PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
} from '@/lib/access-requests/notification-events'
import { v2AccessRequestErrorPolicy } from '@/lib/api/server/routes/access-requests'
import { authorizeWorkspaceOperation } from '@/lib/core/application/workspace-authorization'
import { resolveVerifiedUserAccessControlContext } from '@/lib/permission-groups/resolve.server'
import { tableOperations } from '@/lib/table/application/operations'
import { getWorkspaceWithOwner } from '@/lib/workspaces/permissions/utils'

const schemaName = `access_flow_${generateId().replaceAll('-', '')}`
const connection = postgres(readTestDatabaseUrl(), {
  max: 3,
  prepare: false,
  connection: {
    search_path: schemaName,
    application_name: schemaName,
    statement_timeout: 5000,
  },
  onnotice: () => undefined,
})
const database = drizzle(connection, { schema }) as DbOrTx
const session = (userId: string): SessionPrincipal => ({
  kind: 'session',
  userId,
  sessionId: `fixture-${userId}`,
})
const member = session('member')
const admin = session('admin')
const scope = { kind: 'workspace', workspaceId: 'primary' } as const
const target = { kind: 'feature', configKey: 'hideTablesTab' } as const
const page = { limit: 10, offset: 0 }
const organizationKey = (
  scopes: OrganizationApiKeyScope[] = ['access-requests:create', 'access-requests:review'],
  organizationId = 'org'
): OrganizationApiKeyPrincipal => ({
  kind: 'organization_api_key',
  organizationId,
  keyId: `${organizationId}-key`,
  keyName: organizationId === 'org' ? 'Provisioning bot' : 'Other bot',
  scopes,
})

beforeAll(async () => {
  await connection.unsafe(`CREATE SCHEMA "${schemaName}"`)
  await connection.unsafe(`
    CREATE TABLE "user" (
      id text PRIMARY KEY, name text NOT NULL, email text NOT NULL,
      banned boolean DEFAULT false, ban_expires timestamp, suspended_at timestamp
    );
    CREATE TABLE organization (id text PRIMARY KEY, default_member_usage_limit numeric);
    CREATE TABLE member (
      id text PRIMARY KEY, organization_id text REFERENCES organization(id),
      user_id text REFERENCES "user"(id), role text NOT NULL,
      created_at timestamp NOT NULL DEFAULT now(),
      seat_class text NOT NULL DEFAULT 'platform'
    );
    CREATE TABLE user_stats (
      user_id text PRIMARY KEY, billing_blocked boolean DEFAULT false, billing_blocked_reason text
    );
    CREATE TABLE subscription (
      id text PRIMARY KEY, plan text NOT NULL, reference_id text NOT NULL,
      stripe_customer_id text, stripe_subscription_id text, status text,
      period_start timestamp, period_end timestamp, cancel_at_period_end boolean,
      cancel_at timestamp, canceled_at timestamp, ended_at timestamp, seats integer,
      trial_start timestamp, trial_end timestamp, billing_interval text,
      stripe_schedule_id text, metadata json, last_closed_period_start timestamp, allowance_period_start timestamp, allowance_seats integer, allowance_seat_months numeric
    );
    CREATE TABLE subscription_sponsorship (LIKE public.subscription_sponsorship INCLUDING ALL);
    CREATE TABLE workspace (
      id text PRIMARY KEY, name text NOT NULL, owner_id text REFERENCES "user"(id),
      organization_id text REFERENCES organization(id), workspace_mode text,
      billed_account_user_id text, allow_personal_api_keys boolean DEFAULT true,
      archived_at timestamp, retired_at timestamp
    );
    CREATE TABLE permissions (
      id text PRIMARY KEY, user_id text REFERENCES "user"(id), entity_type text,
      entity_id text, permission_type text, updated_at timestamp DEFAULT now(),
      UNIQUE(user_id, entity_type, entity_id)
    );
    CREATE TABLE permission_group (
      id text PRIMARY KEY, organization_id text REFERENCES organization(id), name text,
      description text, config jsonb NOT NULL DEFAULT '{}', created_by text,
      created_at timestamp DEFAULT now(), updated_at timestamp DEFAULT now(),
      is_default boolean DEFAULT false
    );
    CREATE TABLE permission_group_workspace (
      id text PRIMARY KEY, permission_group_id text REFERENCES permission_group(id),
      workspace_id text REFERENCES workspace(id), organization_id text REFERENCES organization(id),
      created_at timestamp DEFAULT now()
    );
    CREATE TABLE access_grant (LIKE public.access_grant INCLUDING ALL);
    CREATE TABLE access_grant_item (LIKE public.access_grant_item INCLUDING ALL);
    CREATE TABLE access_grant_scope (LIKE public.access_grant_scope INCLUDING ALL);
    CREATE TABLE access_grant_member (LIKE public.access_grant_member INCLUDING ALL);
    CREATE TABLE access_grant_directory_group (LIKE public.access_grant_directory_group INCLUDING ALL);
    CREATE TABLE scim_user (LIKE public.scim_user INCLUDING ALL);
    CREATE TABLE scim_group_member (LIKE public.scim_group_member INCLUDING ALL);
    CREATE TABLE organization_member_usage_limit (
      id text PRIMARY KEY, organization_id text, user_id text, usage_limit numeric,
      set_by text, created_at timestamp DEFAULT now(), updated_at timestamp DEFAULT now(),
      UNIQUE(organization_id, user_id)
    );
    CREATE TABLE organization_access_request_settings (
      organization_id text PRIMARY KEY REFERENCES organization(id),
      allow_requests boolean DEFAULT true, updated_at timestamp DEFAULT now(), updated_by text
    );
    CREATE TABLE organization_api_key (
      id text PRIMARY KEY, organization_id text NOT NULL REFERENCES organization(id),
      name text NOT NULL
    );
    CREATE TABLE permission_access_request (
      id text PRIMARY KEY, organization_id text NOT NULL REFERENCES organization(id),
      requester_id text NOT NULL REFERENCES "user"(id), workspace_id text,
      requested_for text NOT NULL DEFAULT 'requester', scope_key text NOT NULL, target_key text NOT NULL, target jsonb NOT NULL,
      target_label text NOT NULL, membership_id text NOT NULL, group_id text, group_name text,
      reason text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'pending',
      decision_reason text, decided_by text REFERENCES "user"(id), decision jsonb,
      filed_by_kind text, filed_by_user_id text REFERENCES "user"(id) ON DELETE SET NULL,
      filed_by_api_key_id text REFERENCES organization_api_key(id) ON DELETE SET NULL,
      filed_by_name text, decided_by_kind text,
      decided_by_api_key_id text REFERENCES organization_api_key(id) ON DELETE SET NULL,
      decided_by_name text, request_context jsonb,
      created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(),
      decided_at timestamp, expires_at timestamp,
      CHECK (status IN ('pending', 'fulfilled', 'declined', 'cancelled', 'closed'))
    );
    CREATE UNIQUE INDEX pending_request_unique ON permission_access_request
      (organization_id, requester_id, scope_key, target_key) WHERE status = 'pending';
    CREATE TABLE outbox_event (
      id text PRIMARY KEY, event_type text NOT NULL, payload json NOT NULL,
      status text DEFAULT 'pending', attempts integer DEFAULT 0, max_attempts integer DEFAULT 10,
      available_at timestamp DEFAULT now(), locked_at timestamp, last_error text,
      created_at timestamp DEFAULT now(), processed_at timestamp
    );
  `)
  select.mockImplementation((fields) => database.select(fields))
  selectDistinctOn.mockImplementation((on, fields) => database.selectDistinctOn(on, fields))
  transaction.mockImplementation((callback) => database.transaction(callback))

  // Every transition records its organization webhook event through the provisioned
  // `enqueue_organization_webhook_event`, copied into this schema so it writes to the tables here.
  await connection.unsafe(`
    CREATE TABLE organization_webhook_endpoint
      (LIKE public.organization_webhook_endpoint INCLUDING DEFAULTS INCLUDING CONSTRAINTS);
    CREATE TABLE organization_webhook_event
      (LIKE public.organization_webhook_event INCLUDING DEFAULTS INCLUDING CONSTRAINTS);
  `)
  const [{ definition }] = await connection<{ definition: string }[]>`
    SELECT pg_get_functiondef(
      'public.enqueue_organization_webhook_event(text, text, jsonb)'::regprocedure
    ) AS definition
  `
  await connection.unsafe(definition.replace('FUNCTION public.', `FUNCTION "${schemaName}".`))
})

beforeEach(async () => {
  vi.mocked(recordAudit).mockClear()
  setEnvFlags({ isHosted: true, isBillingEnabled: true, isAccessControlEnabled: true })
  await connection.unsafe(`
    TRUNCATE "user", organization, member, user_stats, subscription, workspace, permissions,
      permission_group, permission_group_workspace,
      organization_member_usage_limit, organization_access_request_settings,
      organization_api_key, permission_access_request, outbox_event;
    INSERT INTO "user" (id, name, email) VALUES
      ('admin', 'Admin', 'admin@example.test'), ('member', 'Member', 'member@example.test'),
      ('peer', 'Peer', 'peer@example.test'), ('external', 'External', 'external@example.test'),
      ('outsider', 'Outsider', 'outsider@example.test');
    INSERT INTO organization (id) VALUES ('org'), ('other');
    INSERT INTO organization_api_key VALUES
      ('org-key', 'org', 'Provisioning bot'), ('other-key', 'other', 'Other bot');
    INSERT INTO member VALUES
      ('admin-membership', 'org', 'admin', 'owner'),
      ('member-membership', 'org', 'member', 'member'),
      ('peer-membership', 'org', 'peer', 'member'),
      ('other-owner', 'other', 'outsider', 'owner'),
      ('external-membership', 'other', 'external', 'member');
    INSERT INTO user_stats (user_id) VALUES ('admin'), ('outsider');
    INSERT INTO subscription (id, plan, reference_id, status, metadata) VALUES
      ('org-subscription', 'enterprise', 'org', 'active', '{}'),
      ('other-subscription', 'enterprise', 'other', 'active', '{}');
    INSERT INTO workspace (id, name, owner_id, organization_id, workspace_mode, billed_account_user_id) VALUES
      ('primary', 'Primary', 'admin', 'org', 'organization', 'admin'),
      ('secondary', 'Secondary', 'admin', 'org', 'organization', 'admin'),
      ('foreign', 'Foreign', 'outsider', 'other', 'organization', 'outsider');
    INSERT INTO permissions (id, user_id, entity_type, entity_id, permission_type) VALUES
      ('member-primary', 'member', 'workspace', 'primary', 'write'),
      ('member-secondary', 'member', 'workspace', 'secondary', 'write'),
      ('peer-primary', 'peer', 'workspace', 'primary', 'write'),
      ('external-primary', 'external', 'workspace', 'primary', 'write');
    INSERT INTO permission_group (id, organization_id, name, config, created_by, is_default) VALUES
      ('default', 'org', 'Default', '{"hideTablesTab":true}', 'admin', true),
      ('restricted', 'org', 'Restricted', '{"hideTablesTab":true,"hideFilesTab":true}', 'admin', false);
    INSERT INTO permission_group_workspace (id, permission_group_id, workspace_id, organization_id)
      VALUES ('group-primary', 'restricted', 'primary', 'org');
  `)
})

afterAll(async () => {
  resetEnvFlagsMock()
  try {
    await connection.unsafe(`DROP SCHEMA "${schemaName}" CASCADE`)
  } finally {
    await connection.end()
  }
})

function create(principal = member) {
  return createAccessRequest.execute({
    principal,
    input: { scope, target, reason: 'Need tables for the project' },
  })
}

function preview(requestId: string) {
  return previewAccessRequest.execute({
    principal: admin,
    input: { organizationId: 'org', requestId },
  })
}

function apply(requestId: string, expectedFingerprint: string) {
  return resolveAccessRequest.execute({
    principal: admin,
    input: { organizationId: 'org', requestId, decision: { action: 'apply', expectedFingerprint } },
  })
}

async function authorizeTables(principal = member, workspaceId = 'primary') {
  const workspace = await getWorkspaceWithOwner(workspaceId, { executor: database })
  if (!workspace) throw new Error('Missing fixture workspace')
  return authorizeWorkspaceOperation(
    principal,
    tableOperations.list,
    {
      workspaceId: workspace.id,
      workspaceOrganizationId: workspace.organizationId,
      allowPersonalApiKeys: workspace.allowPersonalApiKeys,
    },
    { executor: database }
  )
}

async function storedState() {
  const [group] = await database
    .select({ config: schema.permissionGroup.config })
    .from(schema.permissionGroup)
    .where(eq(schema.permissionGroup.id, 'restricted'))
  return {
    config: group.config,
    requests: await connection`
      SELECT id, status, decision, decision_reason, decided_by, decided_at, updated_at
      FROM permission_access_request ORDER BY id
    `,
    memberLimits: await connection`
      SELECT organization_id, user_id, usage_limit, set_by, updated_at
      FROM organization_member_usage_limit ORDER BY organization_id, user_id
    `,
    events: await connection`SELECT event_type FROM outbox_event ORDER BY event_type`,
    audit: vi.mocked(recordAudit).mock.calls.map(([entry]) => ({
      action: entry.action,
      actorId: entry.actorId,
      workspaceId: entry.workspaceId,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      metadata: structuredClone(entry.metadata),
    })),
  }
}

describe('access request member-to-admin flow on PostgreSQL', () => {
  it.each([
    {
      name: 'feature and child feature',
      config: { deniedAccessRequests: ['feature:hideTablesTab'] },
      targets: [
        { kind: 'feature', configKey: 'hideTablesTab' },
        { kind: 'feature', configKey: 'disableTableCreation' },
      ],
    },
    {
      name: 'provider and model',
      config: { allowedModelProviders: [], deniedAccessRequests: ['provider:openai'] },
      targets: [
        { kind: 'provider', id: 'openai' },
        { kind: 'model', id: 'gpt-4.1' },
      ],
    },
    {
      name: 'integration and tool',
      config: { allowedIntegrations: [], deniedAccessRequests: ['integration:table_v2'] },
      targets: [
        { kind: 'integration', id: 'table_v2' },
        { kind: 'tool', id: 'table_insert_row' },
      ],
    },
    {
      name: 'individual model',
      config: { deniedModels: ['gpt-4.1'], deniedAccessRequests: ['model:gpt-4.1'] },
      targets: [{ kind: 'model', id: 'gpt-4.1' }],
    },
    {
      name: 'individual tool',
      config: {
        deniedTools: ['table_insert_row'],
        deniedAccessRequests: ['tool:table_insert_row'],
      },
      targets: [{ kind: 'tool', id: 'table_insert_row' }],
    },
    {
      name: 'knowledge connector',
      config: { allowedKnowledgeConnectors: [], deniedAccessRequests: ['knowledge_connector:s3'] },
      targets: [{ kind: 'knowledge_connector', id: 's3' }],
    },
    {
      name: 'file sharing authentication',
      config: { allowedFileShareAuthTypes: [], deniedAccessRequests: ['file_share_auth:public'] },
      targets: [{ kind: 'file_share_auth', id: 'public' }],
    },
    {
      name: 'chat deployment authentication',
      config: { allowedChatDeployAuthTypes: [], deniedAccessRequests: ['chat_deploy_auth:public'] },
      targets: [{ kind: 'chat_deploy_auth', id: 'public' }],
    },
  ] as const)(
    'refuses unavailable $name without recording a request',
    async ({ config, targets }) => {
      await connection`
      UPDATE permission_group SET config = config || ${JSON.stringify(config)}::jsonb
      WHERE id = 'restricted'
    `
      for (const unavailableTarget of targets) {
        const targetKey =
          unavailableTarget.kind === 'feature'
            ? `feature:${unavailableTarget.configKey}`
            : `${unavailableTarget.kind}:${unavailableTarget.id}`
        const discovery = await discoverAccessRequests.execute({
          principal: member,
          input: { ...scope, targetKind: unavailableTarget.kind, targetKey, ...page },
        })
        expect(discovery.entries).toMatchObject([
          { target: unavailableTarget, state: 'unavailable' },
        ])
        await expect(
          createAccessRequest.execute({
            principal: member,
            input: { scope, target: unavailableTarget },
          })
        ).rejects.toMatchObject({ code: 'conflict' })
      }
      const persisted = await storedState()
      expect(persisted.requests).toEqual([])
      expect(persisted.events).toEqual([])
      await expect(authorizeTables()).rejects.toMatchObject({
        detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
      })
    }
  )

  it('rechecks request eligibility at approval while preserving history and cancellation', async () => {
    const { request } = await create()
    await connection`
      UPDATE permission_group SET config = config ||
        '{"deniedAccessRequests":["feature:hideTablesTab"]}'::jsonb
      WHERE id = 'restricted'
    `
    const unavailable = await preview(request.id)
    expect(unavailable).toMatchObject({ canApply: false })
    const before = await storedState()
    await expect(apply(request.id, unavailable.fingerprint)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await storedState()).toEqual(before)
    expect(
      await listMyAccessRequests.execute({
        principal: member,
        input: { scope, ...page },
      })
    ).toMatchObject({ requests: [{ id: request.id, status: 'pending' }] })
    await cancelAccessRequest.execute({
      principal: member,
      input: { scope, requestId: request.id },
    })
    expect((await storedState()).requests).toMatchObject([{ status: 'cancelled' }])
  })

  it('refuses workspace API keys before any protected read or transaction', async () => {
    const readsBefore = select.mock.calls.length
    const transactionsBefore = transaction.mock.calls.length
    await expect(
      createAccessRequest.execute({
        principal: {
          kind: 'workspace_api_key',
          workspaceId: 'primary',
          keyId: 'fixture-key',
          access: 'write',
        },
        input: { scope, target },
      })
    ).rejects.toMatchObject({ detailCode: 'WORKSPACE_KEY_OPERATION_NOT_PERMITTED' })
    expect(select.mock.calls).toHaveLength(readsBefore)
    expect(transaction.mock.calls).toHaveLength(transactionsBefore)
    expect((await storedState()).requests).toEqual([])
    expect(vi.mocked(recordAudit)).not.toHaveBeenCalled()
  })

  it('discovers, deduplicates, previews and applies access through the governing group', async () => {
    await expect(authorizeTables()).rejects.toMatchObject({
      detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    })
    const discovery = await discoverAccessRequests.execute({
      principal: member,
      input: {
        ...scope,
        targetKind: 'feature',
        targetKey: 'feature:hideTablesTab',
        state: 'requestable',
        limit: 1,
        offset: 0,
      },
    })
    expect(discovery.entries).toMatchObject([
      { target, state: 'requestable', pendingRequestId: null },
    ])
    const created = await create()
    expect(created).toMatchObject({
      changed: true,
      request: { status: 'pending', requester: { id: 'member' } },
    })
    expect(await create()).toMatchObject({ changed: false, request: { id: created.request.id } })
    const inbox = await listOrganizationAccessRequests.execute({
      principal: admin,
      input: { organizationId: 'org', status: 'pending', ...page },
    })
    expect(inbox.requests.map(({ id }) => id)).toEqual([created.request.id])
    const prepared = await preview(created.request.id)
    expect(prepared).toMatchObject({
      canApply: true,
      resolutionKind: 'permission',
      group: { id: 'restricted' },
      impact: { memberCount: 4, workspaceCount: 1, workspaceNames: ['Primary'], truncated: false },
    })
    expect(await apply(created.request.id, prepared.fingerprint)).toMatchObject({
      changed: true,
      request: { status: 'fulfilled' },
    })
    await expect(authorizeTables()).resolves.toBeUndefined()
    await expect(authorizeTables(session('peer'))).resolves.toBeUndefined()
    await expect(authorizeTables(session('external'))).resolves.toBeUndefined()
    await expect(authorizeTables(member, 'secondary')).rejects.toMatchObject({
      detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    })
    const effective = await resolveVerifiedUserAccessControlContext(
      'member',
      'primary',
      'org',
      { grants: true },
      database
    )
    expect(effective).toMatchObject({
      entitled: true,
      permissionGroup: { id: 'restricted' },
      config: { hideTablesTab: false, hideFilesTab: true },
    })
    const history = await listMyAccessRequests.execute({
      principal: member,
      input: { scope, ...page },
    })
    expect(history.requests).toMatchObject([{ id: created.request.id, status: 'fulfilled' }])
    const persisted = await storedState()
    expect(persisted.events).toEqual([
      { event_type: PERMISSION_ACCESS_REQUEST_CREATED_EVENT },
      { event_type: PERMISSION_ACCESS_REQUEST_DECIDED_EVENT },
    ])
    expect(vi.mocked(recordAudit).mock.calls.map(([entry]) => entry.action)).toEqual([
      AuditAction.PERMISSION_ACCESS_REQUEST_CREATED,
      AuditAction.PERMISSION_ACCESS_REQUEST_FULFILLED,
      AuditAction.PERMISSION_GROUP_UPDATED,
    ])
    expect(await apply(created.request.id, prepared.fingerprint)).toMatchObject({ changed: false })
    expect(await storedState()).toEqual(persisted)
  })

  it('fulfills an organization member credit-cap request without changing another member', async () => {
    await connection`
      INSERT INTO organization_member_usage_limit (id, organization_id, user_id, usage_limit, set_by)
      VALUES ('member-cap', 'org', 'member', 10, 'admin'), ('peer-cap', 'org', 'peer', 7, 'admin')
    `
    const organizationScope = { kind: 'organization', organizationId: 'org' } as const
    const { request } = await createAccessRequest.execute({
      principal: member,
      input: {
        scope: organizationScope,
        target: { kind: 'usage_limit', id: 'member' },
        reason: 'Need more credits for the project',
      },
    })
    expect(request).toMatchObject({ organizationId: 'org', workspaceId: null, status: 'pending' })
    const prepared = await preview(request.id)
    expect(prepared).toMatchObject({
      canApply: true,
      resolutionKind: 'usage_limit',
      group: null,
      currentLimitCredits: 2000,
      newLimitCredits: null,
    })
    const before = await storedState()
    await expect(apply(request.id, prepared.fingerprint)).rejects.toMatchObject({
      code: 'validation',
    })
    await expect(
      resolveAccessRequest.execute({
        principal: admin,
        input: {
          organizationId: 'org',
          requestId: request.id,
          decision: {
            action: 'apply',
            expectedFingerprint: 'stale-preview',
            newLimitCredits: 3001,
          },
        },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await storedState()).toEqual(before)
    expect(
      await resolveAccessRequest.execute({
        principal: admin,
        input: {
          organizationId: 'org',
          requestId: request.id,
          decision: {
            action: 'apply',
            expectedFingerprint: prepared.fingerprint,
            newLimitCredits: 3001,
          },
        },
      })
    ).toMatchObject({ changed: true, request: { id: request.id, status: 'fulfilled' } })
    const after = await storedState()
    expect(after.memberLimits).toMatchObject([
      { organization_id: 'org', user_id: 'member', usage_limit: '15.005', set_by: 'admin' },
      { organization_id: 'org', user_id: 'peer', usage_limit: '7', set_by: 'admin' },
    ])
    expect(after.memberLimits[1]).toEqual(before.memberLimits[1])
    expect(after.config).toEqual(before.config)
    expect(after.audit.map(({ action }) => action)).toEqual([
      AuditAction.PERMISSION_ACCESS_REQUEST_CREATED,
      AuditAction.PERMISSION_ACCESS_REQUEST_FULFILLED,
      AuditAction.ORG_MEMBER_USAGE_LIMIT_CHANGED,
    ])
    const history = await listMyAccessRequests.execute({
      principal: member,
      input: { scope: organizationScope, ...page },
    })
    expect(history.requests).toMatchObject([
      {
        id: request.id,
        target: request.target,
        reason: request.reason,
        createdAt: request.createdAt,
        status: 'fulfilled',
        workspaceId: null,
      },
    ])
    expect(await preview(request.id)).toMatchObject({
      canApply: false,
      resolutionKind: 'usage_limit',
      currentLimitCredits: 2000,
      newLimitCredits: 3001,
      fingerprint: prepared.fingerprint,
    })
  })

  it('gives the organization owner nothing to raise under a default they are not covered by', async () => {
    await connection`UPDATE organization SET default_member_usage_limit = 10 WHERE id = 'org'`
    const organizationScope = { kind: 'organization', organizationId: 'org' } as const
    const discover = async (principal: SessionPrincipal) => {
      const { entries } = await discoverAccessRequests.execute({
        principal,
        input: { ...organizationScope, ...page, targetKind: 'usage_limit' },
      })
      return entries.map(({ state }) => state)
    }

    expect(await discover(admin)).toEqual(['allowed'])
    expect(await discover(member)).toEqual(['requestable'])
    await expect(
      createAccessRequest.execute({
        principal: admin,
        input: { scope: organizationScope, target: { kind: 'usage_limit', id: 'member' } },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  it('cannot raise a request under the default once its requester owns the organization', async () => {
    await connection`UPDATE organization SET default_member_usage_limit = 10 WHERE id = 'org'`
    const { request } = await createAccessRequest.execute({
      principal: member,
      input: {
        scope: { kind: 'organization', organizationId: 'org' },
        target: { kind: 'usage_limit', id: 'member' },
      },
    })
    await connection`
      UPDATE member SET role = CASE user_id WHEN 'member' THEN 'owner' ELSE 'admin' END
      WHERE user_id IN ('member', 'admin')
    `
    const reason = 'The requester no longer has a member credit limit.'
    const prepared = await preview(request.id)
    expect(prepared).toMatchObject({ canApply: false, unavailableReason: reason })

    await expect(
      resolveAccessRequest.execute({
        principal: admin,
        input: {
          organizationId: 'org',
          requestId: request.id,
          decision: {
            action: 'apply',
            expectedFingerprint: prepared.fingerprint,
            newLimitCredits: 3001,
          },
        },
      })
    ).rejects.toMatchObject({ code: 'conflict', message: reason })
    expect((await storedState()).memberLimits).toEqual([])
  })

  it('raises a member on the organization default by giving them their own cap', async () => {
    await connection`UPDATE organization SET default_member_usage_limit = 10 WHERE id = 'org'`
    const organizationScope = { kind: 'organization', organizationId: 'org' } as const
    const { request } = await createAccessRequest.execute({
      principal: member,
      input: {
        scope: organizationScope,
        target: { kind: 'usage_limit', id: 'member' },
        reason: 'Need more credits than the default',
      },
    })
    const prepared = await preview(request.id)
    expect(prepared).toMatchObject({
      canApply: true,
      resolutionKind: 'usage_limit',
      currentLimitCredits: 2000,
    })

    await connection`UPDATE organization SET default_member_usage_limit = 12 WHERE id = 'org'`
    const resolve = (expectedFingerprint: string, newLimitCredits: number) =>
      resolveAccessRequest.execute({
        principal: admin,
        input: {
          organizationId: 'org',
          requestId: request.id,
          decision: { action: 'apply', expectedFingerprint, newLimitCredits },
        },
      })
    await expect(resolve(prepared.fingerprint, 3001)).rejects.toMatchObject({ code: 'conflict' })
    const refreshed = await preview(request.id)
    expect(refreshed).toMatchObject({ canApply: true, currentLimitCredits: 2400 })

    expect(await resolve(refreshed.fingerprint, 3001)).toMatchObject({
      changed: true,
      request: { status: 'fulfilled' },
    })
    expect((await storedState()).memberLimits).toMatchObject([
      { organization_id: 'org', user_id: 'member', usage_limit: '15.005', set_by: 'admin' },
    ])
  })

  it.each(['decline', 'cancel'] as const)(
    'keeps the policy denied after %s and makes the decision idempotent',
    async (action) => {
      const { request } = await create()
      const decide = () =>
        action === 'cancel'
          ? cancelAccessRequest.execute({
              principal: member,
              input: { scope, requestId: request.id },
            })
          : resolveAccessRequest.execute({
              principal: admin,
              input: {
                organizationId: 'org',
                requestId: request.id,
                decision: { action: 'decline', reason: 'Not needed for this role' },
              },
            })
      expect(await decide()).toMatchObject({
        changed: true,
        request: { status: action === 'cancel' ? 'cancelled' : 'declined' },
      })
      const persisted = await storedState()
      expect(persisted.config).toMatchObject({ hideTablesTab: true, hideFilesTab: true })
      expect(persisted.events).toHaveLength(2)
      expect(await decide()).toMatchObject({ changed: false })
      expect(await storedState()).toEqual(persisted)
      await expect(authorizeTables()).rejects.toMatchObject({
        detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
      })
    }
  )

  it.each(['policy', 'audience'] as const)(
    'rejects a stale preview after %s changes without partial writes',
    async (change) => {
      const { request } = await create()
      const prepared = await preview(request.id)
      if (change === 'policy') {
        await connection`UPDATE permission_group SET config = config || '{"disableTableExport":true}'::jsonb WHERE id = 'restricted'`
      } else {
        await connection`DELETE FROM permissions WHERE id = 'peer-primary'`
      }
      const persisted = await storedState()
      await expect(apply(request.id, prepared.fingerprint)).rejects.toMatchObject({
        code: 'conflict',
      })
      expect(await storedState()).toEqual(persisted)
      const refreshed = await preview(request.id)
      expect(refreshed.fingerprint).not.toBe(prepared.fingerprint)
      expect(await apply(request.id, refreshed.fingerprint)).toMatchObject({
        request: { status: 'fulfilled' },
      })
    }
  )

  it('enforces admin, requester and organization scope against real memberships', async () => {
    const { request } = await create()
    const persisted = await storedState()
    await expect(
      previewAccessRequest.execute({
        principal: member,
        input: { organizationId: 'org', requestId: request.id },
      })
    ).rejects.toMatchObject({ detailCode: 'ORGANIZATION_ADMIN_REQUIRED' })
    await expect(
      resolveAccessRequest.execute({
        principal: member,
        input: {
          organizationId: 'org',
          requestId: request.id,
          decision: { action: 'decline', reason: 'No' },
        },
      })
    ).rejects.toMatchObject({ detailCode: 'ORGANIZATION_ADMIN_REQUIRED' })
    await expect(
      cancelAccessRequest.execute({
        principal: session('peer'),
        input: { scope, requestId: request.id },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      cancelAccessRequest.execute({
        principal: member,
        input: { scope: { kind: 'workspace', workspaceId: 'secondary' }, requestId: request.id },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      previewAccessRequest.execute({
        principal: session('outsider'),
        input: { organizationId: 'other', requestId: request.id },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(create(session('outsider'))).rejects.toMatchObject({ code: 'not_found' })
    expect(await storedState()).toEqual(persisted)
  })

  it('allows workspace collaborators to request access without granting organization authority', async () => {
    const { request } = await create(session('external'))
    expect((await preview(request.id)).canApply).toBe(true)
    await expect(
      listMyAccessRequests.execute({
        principal: session('external'),
        input: { scope: { kind: 'organization', organizationId: 'org' }, ...page },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await connection`DELETE FROM permissions WHERE id = 'external-primary'`
    const prepared = await preview(request.id)
    expect(prepared.canApply).toBe(false)
    await expect(apply(request.id, prepared.fingerprint)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect((await storedState()).requests).toMatchObject([{ id: request.id, status: 'pending' }])
  })

  it('preserves history and cancellation while requests are paused', async () => {
    const { request } = await create()
    await updateAccessRequestSettings.execute({
      principal: admin,
      input: { organizationId: 'org', allowRequests: false },
    })
    const discovery = await discoverAccessRequests.execute({
      principal: member,
      input: {
        ...scope,
        targetKind: 'feature',
        targetKey: 'feature:hideTablesTab',
        limit: 1,
        offset: 0,
      },
    })
    expect(discovery).toMatchObject({
      enabled: false,
      entries: [{ target, state: 'requestable', pendingRequestId: request.id }],
    })
    await expect(create()).rejects.toMatchObject({ detailCode: 'ACCESS_REQUESTS_DISABLED' })
    expect(
      (await listMyAccessRequests.execute({ principal: member, input: { scope, ...page } }))
        .requests
    ).toMatchObject([{ id: request.id, status: 'pending' }])
    expect((await preview(request.id)).canApply).toBe(false)
    expect(
      await cancelAccessRequest.execute({
        principal: member,
        input: { scope, requestId: request.id },
      })
    ).toMatchObject({ changed: true, request: { status: 'cancelled' } })
  })

  it('sends one organization webhook event per transition, with the request status', async () => {
    await connection`
      INSERT INTO organization_webhook_endpoint (id, organization_id, url, event_types, encrypted_secret)
      VALUES ('hook', 'org', 'https://hooks.example.test/sim',
        ARRAY['access_request.created', 'access_request.resolved'], 'unused')
    `
    try {
      const cancelled = await create()
      await cancelAccessRequest.execute({
        principal: member,
        input: { scope, requestId: cancelled.request.id },
      })
      const declined = await create()
      await resolveAccessRequest.execute({
        principal: admin,
        input: {
          organizationId: 'org',
          requestId: declined.request.id,
          decision: { action: 'decline', reason: 'Not needed for this role' },
        },
      })
      const closed = await create()
      await connection`DELETE FROM permission_group_workspace WHERE id = 'group-primary'`
      const fulfilled = await create()
      await apply(fulfilled.request.id, (await preview(fulfilled.request.id)).fingerprint)

      const events = await connection<{ type: string; payload: Record<string, unknown> }[]>`
        SELECT type, payload FROM organization_webhook_event
      `
      const summary = events.map(({ type, payload }) => {
        const { accessRequest } = (payload as { data: { accessRequest: Record<string, unknown> } })
          .data
        return {
          type,
          id: accessRequest.id,
          status: accessRequest.status,
          resolvedBy: accessRequest.resolvedBy,
        }
      })
      const created = (id: string) => ({
        type: 'access_request.created',
        id,
        status: 'pending',
        resolvedBy: undefined,
      })
      const decided = (id: string, status: string, resolvedBy: string | null) => ({
        type: 'access_request.resolved',
        id,
        status,
        resolvedBy: resolvedBy && { kind: 'user', id: resolvedBy },
      })
      expect(summary).toHaveLength(8)
      expect(summary).toEqual(
        expect.arrayContaining([
          created(cancelled.request.id),
          decided(cancelled.request.id, 'cancelled', 'member'),
          created(declined.request.id),
          decided(declined.request.id, 'declined', 'admin'),
          created(closed.request.id),
          decided(closed.request.id, 'closed', null),
          created(fulfilled.request.id),
          decided(fulfilled.request.id, 'fulfilled', 'admin'),
        ])
      )
      const deciders = await connection`
        SELECT id, decided_by_kind, decided_by_name FROM permission_access_request
      `
      expect(deciders).toHaveLength(4)
      expect(deciders).toEqual(
        expect.arrayContaining([
          { id: cancelled.request.id, decided_by_kind: 'user', decided_by_name: 'Member' },
          { id: declined.request.id, decided_by_kind: 'user', decided_by_name: 'Admin' },
          { id: closed.request.id, decided_by_kind: null, decided_by_name: null },
        ])
      )
      expect(
        await connection`
          SELECT id FROM outbox_event WHERE event_type = 'organization-webhook.fanout'
        `
      ).toHaveLength(8)
    } finally {
      await connection`
        TRUNCATE organization_webhook_endpoint, organization_webhook_event, outbox_event
      `
    }
  })
})

describe('access requests filed for a member on PostgreSQL', () => {
  function fileFor(
    principal: Parameters<typeof createAccessRequest.execute>[0]['principal'],
    requesterUserId = 'member',
    input = {}
  ) {
    return createAccessRequest.execute({
      principal,
      input: {
        scope,
        target,
        reason: 'Provisioned from the access portal',
        requesterUserId,
        ...input,
      },
    })
  }

  async function filedRows() {
    return connection`
      SELECT requester_id, status, decided_by, decided_by_kind, decided_by_api_key_id,
        decided_by_name, filed_by_kind, filed_by_user_id, filed_by_api_key_id, filed_by_name,
        request_context
      FROM permission_access_request ORDER BY created_at, id
    `
  }

  it('files for a member as the member, recording the key and its context', async () => {
    const context = {
      externalRef: 'REQ-1',
      approvedBy: 'Approver',
      evidence: ['https://example.test/1'],
    }
    const { request } = await fileFor(organizationKey(), 'member', { context })
    expect(request).toMatchObject({
      requester: { id: 'member' },
      filedBy: { kind: 'organization_api_key', id: 'org-key', name: 'Provisioning bot' },
      context,
    })
    expect(await filedRows()).toMatchObject([
      {
        requester_id: 'member',
        filed_by_kind: 'organization_api_key',
        filed_by_api_key_id: 'org-key',
        filed_by_user_id: null,
      },
    ])
    expect(vi.mocked(recordAudit).mock.calls.map(([entry]) => entry)).toMatchObject([
      {
        action: AuditAction.PERMISSION_ACCESS_REQUEST_CREATED,
        actorId: null,
        actorName: 'Provisioning bot',
        metadata: {
          requesterId: 'member',
          filedBy: { kind: 'organization_api_key' },
          requestContext: context,
        },
      },
    ])
  })

  it("keeps the policy reason on a member's request replaced by someone filing for them", async () => {
    await fileFor(session('member'))
    await connection`DELETE FROM permission_group_workspace WHERE id = 'group-primary'`
    await fileFor(organizationKey())

    /** Only a requester asking again themselves is spared the email the policy reason sends. */
    const [replaced] = await connection`
      SELECT status, decision_reason FROM permission_access_request ORDER BY created_at, id LIMIT 1
    `
    expect(replaced).toEqual({
      status: 'closed',
      decision_reason: 'Membership or the governing policy changed after this request was created.',
    })
  })

  it('refuses an ordinary member filing for someone else without recording anything', async () => {
    await expect(fileFor(session('peer'))).rejects.toMatchObject({
      detailCode: 'ORGANIZATION_ADMIN_REQUIRED',
    })
    await expect(
      createAccessRequest.execute({
        principal: member,
        input: { scope, target, context: { approvedBy: 'Someone important' } },
      })
    ).rejects.toMatchObject({ detailCode: 'ORGANIZATION_ADMIN_REQUIRED' })
    expect(await filedRows()).toEqual([])
    expect((await storedState()).events).toEqual([])
  })

  it('refuses an ordinary member discovering for someone else before reading any catalog', async () => {
    catalogReads.mockClear()
    await expect(
      discoverAccessRequests.execute({
        principal: session('peer'),
        input: { ...scope, forUserId: 'member', ...page },
      })
    ).rejects.toMatchObject({ detailCode: 'ORGANIZATION_ADMIN_REQUIRED' })
    expect(catalogReads).not.toHaveBeenCalled()
  })

  it('refuses Chat acting for one member from naming another', async () => {
    const chat = createDelegatedPrincipal({
      subjectUserId: 'member',
      workspaceId: 'primary',
      audience: 'sim:settings',
    })
    await expect(fileFor(chat, 'peer')).rejects.toMatchObject({
      detailCode: 'PRINCIPAL_KIND_NOT_PERMITTED',
    })
    expect(await filedRows()).toEqual([])
  })

  it.each([
    {
      name: 'a key without the filing scope',
      principal: organizationKey(['access-requests:review']),
    },
    { name: "another organization's key", principal: organizationKey(undefined, 'other') },
  ])('answers $name as missing', async ({ principal }) => {
    await expect(fileFor(principal)).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      discoverAccessRequests.execute({
        principal,
        input: { kind: 'organization', organizationId: 'org', forUserId: 'member', ...page },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(await filedRows()).toEqual([])
  })

  it("answers a key on another organization's workspace exactly like a missing workspace", async () => {
    const answer = async (workspaceId: string, requesterUserId: string) => {
      const error = await createAccessRequest
        .execute({
          principal: organizationKey(),
          input: { scope: { kind: 'workspace', workspaceId }, target, requesterUserId },
        })
        .then(
          () => null,
          (caught: unknown) => caught
        )
      const response = v2AccessRequestErrorPolicy.render(error)
      if (!response) throw new Error('The v2 error policy rendered no response')
      return { status: response.status, body: await response.json() }
    }
    const foreign = await answer('foreign', 'external')
    expect(foreign.status).toBe(404)
    expect(foreign).toEqual(await answer('missing', 'member'))
    expect(await filedRows()).toEqual([])
  })

  it.each([
    {
      name: 'no member',
      requesterUserId: undefined,
      scope,
      message: 'requesterUserId is required with an organization API key',
    },
    {
      name: 'someone outside the organization',
      requesterUserId: 'outsider',
      scope: { kind: 'organization', organizationId: 'org' },
      message: 'requesterUserId is not a member of this organization',
    },
    {
      name: 'a workspace collaborator from another organization',
      requesterUserId: 'external',
      scope,
      message: 'requesterUserId is not a member of this organization',
    },
  ] as const)('refuses a key naming $name', async ({ requesterUserId, scope, message }) => {
    await expect(
      createAccessRequest.execute({
        principal: organizationKey(),
        input: { scope, target, requesterUserId },
      })
    ).rejects.toMatchObject({ code: 'validation', message })
    expect(await filedRows()).toEqual([])
  })

  it('refuses a member without access to the workspace', async () => {
    await expect(
      createAccessRequest.execute({
        principal: admin,
        input: {
          scope: { kind: 'workspace', workspaceId: 'secondary' },
          target,
          requesterUserId: 'peer',
        },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: 'requesterUserId is not a member of this workspace',
    })
    expect(await filedRows()).toEqual([])
  })

  it('evaluates the member, not the caller: what the member cannot request is refused', async () => {
    await connection`UPDATE permissions SET permission_type = 'read' WHERE id = 'member-primary'`
    const writeOnly = { kind: 'feature', configKey: 'disableTableCreation' } as const
    const lookup = {
      ...scope,
      targetKind: 'feature',
      targetKey: 'feature:disableTableCreation',
      ...page,
    } as const
    const adminView = await discoverAccessRequests.execute({ principal: admin, input: lookup })
    expect(adminView.entries).toMatchObject([{ target: writeOnly, state: 'allowed' }])
    for (const principal of [admin, organizationKey()]) {
      const memberView = await discoverAccessRequests.execute({
        principal,
        input: { ...lookup, forUserId: 'member' },
      })
      expect(memberView.entries).toMatchObject([
        {
          target: writeOnly,
          state: 'unavailable',
          reason: 'Your workspace role does not permit this action.',
        },
      ])
      await expect(
        createAccessRequest.execute({
          principal,
          input: { scope, target: writeOnly, requesterUserId: 'member' },
        })
      ).rejects.toMatchObject({
        code: 'conflict',
        message: 'The member cannot request this item',
      })
    }
    expect(await filedRows()).toEqual([])
  })

  it('keeps one pending request when the key and then the member file the same target, and lets the member cancel it', async () => {
    const filed = await fileFor(organizationKey())
    const own = await create()
    expect(own).toMatchObject({ changed: false, request: { id: filed.request.id } })
    expect(await filedRows()).toHaveLength(1)
    const discovery = await discoverAccessRequests.execute({
      principal: organizationKey(),
      input: { ...scope, targetKey: 'feature:hideTablesTab', forUserId: 'member', ...page },
    })
    expect(discovery.entries).toMatchObject([{ pendingRequestId: filed.request.id }])
    expect(
      await cancelAccessRequest.execute({
        principal: member,
        input: { scope, requestId: filed.request.id },
      })
    ).toMatchObject({ changed: true, request: { status: 'cancelled' } })
    expect(await filedRows()).toMatchObject([{ status: 'cancelled', decided_by: 'member' }])
  })

  it('lets an administrator file for a member, shows the member who filed it, and lets the filer cancel', async () => {
    const { request } = await fileFor(admin)
    expect(request.filedBy).toEqual({ kind: 'user', id: 'admin', name: 'Admin' })
    const mine = await listMyAccessRequests.execute({
      principal: member,
      input: { scope, ...page },
    })
    expect(mine.requests).toMatchObject([{ id: request.id, filedBy: { name: 'Admin' } }])
    await expect(
      cancelAccessRequest.execute({
        principal: session('peer'),
        input: { scope, requestId: request.id },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(
      await cancelAccessRequest.execute({
        principal: admin,
        input: { scope, requestId: request.id },
      })
    ).toMatchObject({ changed: true, request: { status: 'cancelled' } })
  })

  it('refuses filing for a member by an administrator whose account is suspended', async () => {
    await connection`UPDATE "user" SET suspended_at = now() WHERE id = 'admin'`
    await expect(fileFor(admin)).rejects.toMatchObject({ code: 'not_found' })
    expect(await filedRows()).toEqual([])
  })

  it('refuses cancellation to a filer who no longer administers the organization', async () => {
    const { request } = await fileFor(admin)
    await connection`UPDATE member SET role = 'member' WHERE id = 'admin-membership'`
    await connection`
      INSERT INTO permissions (id, user_id, entity_type, entity_id, permission_type)
      VALUES ('admin-primary', 'admin', 'workspace', 'primary', 'write')
    `
    await expect(
      cancelAccessRequest.execute({ principal: admin, input: { scope, requestId: request.id } })
    ).rejects.toMatchObject({ detailCode: 'ORGANIZATION_ADMIN_REQUIRED' })
    expect(await filedRows()).toMatchObject([{ status: 'pending', decided_by: null }])
  })

  it("keeps the filer's name after the key is revoked", async () => {
    const { request } = await fileFor(organizationKey())
    await connection`DELETE FROM organization_api_key WHERE id = 'org-key'`
    const mine = await listMyAccessRequests.execute({
      principal: member,
      input: { scope, ...page },
    })
    expect(mine.requests).toMatchObject([
      {
        id: request.id,
        filedBy: { kind: 'organization_api_key', id: null, name: 'Provisioning bot' },
      },
    ])
  })

  it('lets the same key file and resolve a request, recording the key as its decider and in both audit records', async () => {
    const key = organizationKey()
    const { request } = await fileFor(key)
    const prepared = await previewAccessRequest.execute({
      principal: key,
      input: { organizationId: 'org', requestId: request.id },
    })
    expect(
      await resolveAccessRequest.execute({
        principal: key,
        input: {
          organizationId: 'org',
          requestId: request.id,
          decision: { action: 'apply', expectedFingerprint: prepared.fingerprint },
        },
      })
    ).toMatchObject({
      changed: true,
      request: {
        status: 'fulfilled',
        decidedBy: { kind: 'organization_api_key', id: 'org-key', name: 'Provisioning bot' },
      },
    })
    expect(await filedRows()).toMatchObject([
      {
        status: 'fulfilled',
        decided_by: null,
        decided_by_kind: 'organization_api_key',
        decided_by_api_key_id: 'org-key',
        decided_by_name: 'Provisioning bot',
      },
    ])
    expect(
      vi.mocked(recordAudit).mock.calls.map(([entry]) => ({
        action: entry.action,
        actorId: entry.actorId,
        actorName: entry.actorName,
      }))
    ).toEqual([
      {
        action: AuditAction.PERMISSION_ACCESS_REQUEST_CREATED,
        actorId: null,
        actorName: 'Provisioning bot',
      },
      {
        action: AuditAction.PERMISSION_ACCESS_REQUEST_FULFILLED,
        actorId: null,
        actorName: 'Provisioning bot',
      },
      {
        action: AuditAction.PERMISSION_GROUP_UPDATED,
        actorId: null,
        actorName: 'Provisioning bot',
      },
    ])
  })

  it('refuses review to a key that may only file', async () => {
    const key = organizationKey(['access-requests:create'])
    const { request } = await fileFor(key)
    const persisted = await storedState()
    await expect(
      resolveAccessRequest.execute({
        principal: key,
        input: {
          organizationId: 'org',
          requestId: request.id,
          decision: { action: 'decline', reason: 'Not needed' },
        },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      listOrganizationAccessRequests.execute({
        principal: key,
        input: { organizationId: 'org', ...page },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(await storedState()).toEqual(persisted)
  })
})
