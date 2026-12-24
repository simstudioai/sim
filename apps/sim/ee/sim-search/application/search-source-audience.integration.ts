/**
 * Who can use a Search source, against real Postgres: the default group, everywhere grants and the
 * combined approval (SIM-1508).
 */
import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  accessGrant,
  accessGrantDirectoryGroup,
  accessGrantMember,
  auditLog,
  credential,
  knowledgeBase,
  knowledgeConnector,
  member,
  organizationSearchIntegration,
  permissionAccessRequest,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  resourcePolicy,
  scimConnection,
  scimGroup,
  scimGroupMember,
  scimUser,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const flags = vi.hoisted(() => ({ accessControl: true }))
vi.mock('@/lib/core/config/env-flags', async (original) => ({
  ...(await original<typeof import('@/lib/core/config/env-flags')>()),
  get isAccessControlEnabled() {
    return flags.accessControl
  },
}))
vi.hoisted(() => {
  Object.assign(process.env, {
    JIRA_CLIENT_ID: 'audience-fixture-client',
    JIRA_CLIENT_SECRET: 'audience-fixture-client-secret',
    GOOGLE_CLIENT_ID: 'audience-google-fixture-client',
    GOOGLE_CLIENT_SECRET: 'audience-google-fixture-secret',
    SALESFORCE_CLIENT_ID: 'audience-salesforce-fixture-client',
    SALESFORCE_CLIENT_SECRET: 'audience-salesforce-fixture-secret',
  })
})

import {
  createAccessGrant,
  deleteAccessGrant,
  listAccessItemHolders,
  readMemberEffectiveAccess,
} from '@/lib/access-grants/application/use-cases'
import {
  createAccessRequest,
  discoverAccessRequests,
} from '@/lib/access-requests/application/requests'
import {
  previewAccessRequest,
  resolveAccessRequest,
} from '@/lib/access-requests/application/review'
import { requireAssistantToolAccess } from '@/lib/assistant-actions/catalog'
import {
  credentialId,
  groupId,
  organizationId,
  otherCredentialId,
  ownerId as memberId,
  principal as memberSession,
  registerToolPermissionsFixture,
  secondCredentialId,
} from '@/lib/assistant-actions/tool-permissions.test-helpers'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { startOrganizationAccountConnection } from '@/lib/credential-groups/application/organization-accounts'
import {
  listLiveAccounts,
  loadUsableSearchSources,
  resolveLiveAccount,
} from '@/lib/knowledge/live/accounts'
import { defaultLiveSearchPolicy } from '@/lib/knowledge/live/policy-schema'
import { LIVE_SEARCH_PROVIDER_IDS } from '@/lib/knowledge/search/live-provider-catalog'
import { updatePermissionGroup } from '@/lib/permission-groups/application/use-cases'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import {
  approveSearchIntegration,
  listSearchIntegrations,
  readSearchIntegrationAccounts,
} from '@/ee/sim-search/application/search-integrations'
import { listSearchSources } from '@/ee/sim-search/application/search-sources'

registerToolPermissionsFixture()

const adminId = generateId()
const workspaceId = generateId()
const defaultGroupId = generateId()
const admin: SessionPrincipal = { kind: 'session', userId: adminId, sessionId: generateId() }
const viewer = { userId: memberId, grants: true }

const setAudience = (connectorType: string, audience: 'everyone' | 'granted') =>
  approveSearchIntegration.execute({
    principal: admin,
    input: { organizationId, connectorType, approved: true, audience },
  })

const removeJira = () =>
  approveSearchIntegration.execute({
    principal: admin,
    input: { organizationId, connectorType: 'jira', approved: false },
  })

const grant = (input: { workspaceIds?: string[]; items?: string[] } = {}) =>
  createAccessGrant.execute({
    principal: admin,
    input: {
      organizationId,
      name: `Grant ${generateId()}`,
      reason: 'Fixture',
      items: input.items ?? ['search_source:jira'],
      ...(input.workspaceIds ? { workspaceIds: input.workspaceIds } : { appliesEverywhere: true }),
      endsAt: null,
      members: [{ userId: memberId, endsAt: null }],
    },
  })

const connectedSources = async (who = viewer) =>
  (await listLiveAccounts({ organizationId }, who)).map((account) => account.provider)

const statusFor = async (principal: SessionPrincipal, connectorType = 'jira') =>
  (await listSearchIntegrations.execute({ principal, input: { organizationId } })).find(
    (entry) => entry.connectorType === connectorType
  )

const defaultList = async () => {
  const [group] = await db
    .select({ config: permissionGroup.config })
    .from(permissionGroup)
    .where(eq(permissionGroup.id, defaultGroupId))
  return (group?.config as { allowedSearchSources?: string[] | null } | undefined)
    ?.allowedSearchSources
}

const addDefaultGroup = () =>
  db.insert(permissionGroup).values({
    id: defaultGroupId,
    organizationId,
    name: 'Everyone',
    createdBy: adminId,
    isDefault: true,
    config: {},
  })

/** Puts someone in a new directory group; deleting the connection removes everything it holds. */
const addDirectoryMember = async (userId: string) => {
  const connectionId = generateId()
  const directoryGroupId = generateId()
  const scimUserId = generateId()
  await db.insert(scimConnection).values({ id: connectionId, organizationId })
  await db.insert(scimUser).values({
    id: scimUserId,
    connectionId,
    userId,
    userName: `${userId}@example.test`,
    attributes: {
      userName: `${userId}@example.test`,
      active: true,
      name: { formatted: 'Mail user' },
      emails: [{ value: `${userId}@example.test`, primary: true }],
    },
    orderKey: scimUserId,
  })
  await db.insert(scimGroup).values({
    id: directoryGroupId,
    connectionId,
    displayName: 'Mail users',
    displayNameKey: 'mail users',
    orderKey: directoryGroupId,
  })
  await db
    .insert(scimGroupMember)
    .values({ id: generateId(), groupId: directoryGroupId, scimUserId })
  return {
    groupId: directoryGroupId,
    scimUserId,
    remove: () => db.delete(scimConnection).where(eq(scimConnection.id, connectionId)),
  }
}

describe('Search source audience', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: adminId,
      name: 'Audience admin',
      email: `${adminId}@example.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(member).values({
      id: generateId(),
      userId: adminId,
      organizationId,
      role: 'owner',
    })
    await insertWorkspaceFixture(db, [
      {
        id: workspaceId,
        name: 'Audience fixture',
        ownerId: adminId,
        billedAccountUserId: adminId,
        organizationId,
        workspaceMode: 'organization',
      },
    ])
  })

  beforeEach(addDefaultGroup)

  afterEach(async () => {
    await db.delete(accessGrant).where(eq(accessGrant.organizationId, organizationId))
    await db.delete(permissionGroup).where(eq(permissionGroup.organizationId, organizationId))
  })

  afterAll(async () => {
    await db.delete(auditLog).where(eq(auditLog.actorId, adminId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, adminId))
  })

  it('keeps every source open for a default group saved before the setting existed', async () => {
    expect(await defaultList()).toBeUndefined()
    expect(await connectedSources()).toContain('jira')
  })

  it('withholds only the chosen source, in the organization and in its workspaces', async () => {
    await setAudience('jira', 'granted')

    expect(await defaultList()).toEqual(LIVE_SEARCH_PROVIDER_IDS.filter((id) => id !== 'jira'))
    expect(await connectedSources()).not.toContain('jira')
    const inWorkspace = await loadUsableSearchSources({ workspaceId }, viewer)
    expect(inWorkspace?.get('jira')).toBe(false)
    expect(inWorkspace?.get('google_drive')).toBe(true)
    await expect(
      requireAssistantToolAccess({ organizationId, ...viewer }, 'jira', 'jira_retrieve')
    ).rejects.toMatchObject({ code: 'forbidden', capability: 'search.sources' })
    await setAudience('jira', 'everyone')
    expect(await defaultList()).toBeNull()
    expect(await connectedSources()).toContain('jira')
  })

  it('refuses to connect an account for a withheld source', async () => {
    const policyId = generateId()
    await db.insert(resourcePolicy).values({
      id: policyId,
      organizationId,
      resourceType: 'credential_group',
      resourceId: groupId,
      document: {
        version: 2,
        resource: { type: 'credential_group', id: groupId },
        statements: [],
      },
    })
    try {
      await setAudience('jira', 'granted')
      await expect(
        startOrganizationAccountConnection.execute({
          principal: memberSession,
          input: { organizationId, optionId: 'jira' },
        })
      ).rejects.toMatchObject({ code: 'forbidden', capability: 'search.sources' })
    } finally {
      await db.delete(resourcePolicy).where(eq(resourcePolicy.id, policyId))
    }
  })

  it('tells a member a source they lack is limited, and a removed one only that it is off', async () => {
    await setAudience('jira', 'granted')

    expect(await statusFor(admin)).toMatchObject({ approved: true, withheld: true })
    expect(await statusFor(memberSession)).toMatchObject({ approved: false, withheld: true })

    await removeJira()
    const removed = await statusFor(memberSession)
    expect(removed?.approved).toBe(false)
    expect(removed?.withheld).toBeUndefined()
  })

  describe('requesting access', () => {
    const scope = { kind: 'organization', organizationId } as const
    const target = { kind: 'search_source', id: 'jira' } as const

    const discover = async () =>
      (
        await discoverAccessRequests.execute({
          principal: memberSession,
          input: {
            ...scope,
            targetKind: 'search_source',
            targetKey: 'search_source:jira',
            limit: 1,
            offset: 0,
          },
        })
      ).entries
    const request = async () =>
      (
        await createAccessRequest.execute({
          principal: memberSession,
          input: { scope, target, reason: 'Searching tickets' },
        })
      ).request
    const preview = (requestId: string, outcome: 'grant' | 'policy') =>
      previewAccessRequest.execute({
        principal: admin,
        input: { organizationId, requestId, outcome },
      })
    const approve = async (requestId: string, outcome: 'grant' | 'policy') => {
      const { fingerprint } = await preview(requestId, outcome)
      return resolveAccessRequest.execute({
        principal: admin,
        input: {
          organizationId,
          requestId,
          decision: { action: 'apply', expectedFingerprint: fingerprint, outcome },
        },
      })
    }

    afterEach(() =>
      db
        .delete(permissionAccessRequest)
        .where(eq(permissionAccessRequest.organizationId, organizationId))
    )

    it('gives only the requester the source when an admin approves it for them', async () => {
      await setAudience('jira', 'granted')
      expect(await discover()).toMatchObject([
        { target, state: 'requestable', pendingRequestId: null },
      ])
      const { id } = await request()
      expect(await discover()).toMatchObject([{ state: 'requestable', pendingRequestId: id }])
      expect(await connectedSources()).not.toContain('jira')

      await approve(id, 'grant')

      expect(await connectedSources()).toContain('jira')
      expect(await discover()).toMatchObject([{ state: 'allowed' }])
      expect(await defaultList()).not.toContain('jira')
      expect(await statusFor(admin)).toMatchObject({ withheld: true })
    })

    it('opens the source to everyone when an admin approves it for the group', async () => {
      await setAudience('jira', 'granted')
      const { id } = await request()
      expect(await preview(id, 'policy')).toMatchObject({
        canApply: true,
        changes: [{ configKey: 'allowedSearchSources', label: 'Allowed Sim Search sources' }],
      })

      await approve(id, 'policy')

      expect((await statusFor(admin))?.withheld).toBeUndefined()
      expect(await connectedSources()).toContain('jira')
    })

    it('takes no request for a source the organization removed, nor approves an open one', async () => {
      await setAudience('jira', 'granted')
      const { id } = await request()

      await removeJira()

      expect(await discover()).toEqual([])
      await expect(request()).rejects.toMatchObject({ code: 'validation' })
      expect(await preview(id, 'grant')).toMatchObject({ canApply: false })
    })
  })

  it('gives the source to a grant holder until the grant ends, not to a run standing in for them', async () => {
    await setAudience('jira', 'granted')
    const created = await grant()

    expect(await connectedSources()).toContain('jira')
    expect((await statusFor(memberSession))?.approved).toBe(true)
    await requireAssistantToolAccess({ organizationId, ...viewer }, 'jira', 'jira_retrieve')
    expect(await connectedSources({ userId: memberId, grants: false })).not.toContain('jira')

    await db
      .update(accessGrantMember)
      .set({ endsAt: new Date(Date.now() - 60_000) })
      .where(eq(accessGrantMember.grantId, created.id))
    expect(await connectedSources()).not.toContain('jira')
  })

  it('stops a read from an earlier result once the grant is deleted', async () => {
    await setAudience('jira', 'granted')
    const created = await grant()
    const account = (await listLiveAccounts({ organizationId }, viewer)).find(
      ({ provider }) => provider === 'jira'
    )
    if (!account) throw new Error('The granted Jira account was not listed')
    await resolveLiveAccount({ organizationId }, viewer, account.id)

    await deleteAccessGrant.execute({
      principal: admin,
      input: { organizationId, grantId: created.id },
    })
    await expect(resolveLiveAccount({ organizationId }, viewer, account.id)).rejects.toThrow(
      'no longer available'
    )
  })

  it('refuses a source in a grant limited to workspaces', async () => {
    await expect(grant({ workspaceIds: [workspaceId] })).rejects.toMatchObject({
      code: 'validation',
    })
  })

  it('lets the organization switch override a grant', async () => {
    await setAudience('jira', 'granted')
    await grant()
    await removeJira()
    expect(await connectedSources()).not.toContain('jira')
  })

  it('leaves the source off when its audience cannot be saved', async () => {
    await db.delete(permissionGroup).where(eq(permissionGroup.organizationId, organizationId))
    const saved = and(
      eq(organizationSearchIntegration.organizationId, organizationId),
      eq(organizationSearchIntegration.connectorType, 'gitlab')
    )

    await expect(
      approveSearchIntegration.execute({
        principal: admin,
        input: {
          organizationId,
          connectorType: 'gitlab',
          approved: true,
          policy: defaultLiveSearchPolicy('gitlab'),
          audience: 'granted',
        },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    expect(await db.select().from(organizationSearchIntegration).where(saved)).toEqual([])
  })

  describe('turning a source on for grant holders', () => {
    const turnOnGitlab = () =>
      approveSearchIntegration.execute({
        principal: admin,
        input: {
          organizationId,
          connectorType: 'gitlab',
          approved: true,
          audience: 'granted',
          turnOn: true,
        },
      })

    afterEach(async () => {
      await db
        .delete(organizationSearchIntegration)
        .where(
          and(
            eq(organizationSearchIntegration.organizationId, organizationId),
            eq(organizationSearchIntegration.connectorType, 'gitlab')
          )
        )
    })

    it('adds a source that is off, already limited', async () => {
      await turnOnGitlab()
      expect(await statusFor(admin, 'gitlab')).toMatchObject({
        approved: true,
        audience: 'granted',
      })
      expect(await statusFor(memberSession, 'gitlab')).toMatchObject({
        approved: false,
        withheld: true,
      })
    })

    it('leaves a source off when there is no default group to limit it with', async () => {
      await db.delete(permissionGroup).where(eq(permissionGroup.id, defaultGroupId))
      await expect(turnOnGitlab()).rejects.toMatchObject({ code: 'validation' })
      expect((await statusFor(admin, 'gitlab'))?.approved).toBe(false)
    })

    it('does not disconnect accounts', async () => {
      await expect(
        approveSearchIntegration.execute({
          principal: admin,
          input: {
            organizationId,
            connectorType: 'jira',
            approved: true,
            audience: 'granted',
            turnOn: true,
            disconnectAccounts: true,
          },
        })
      ).rejects.toMatchObject({ code: 'validation' })
    })
  })

  describe('when permission groups are not active', () => {
    beforeEach(() => {
      flags.accessControl = false
    })
    afterEach(() => {
      flags.accessControl = true
    })

    it('lets a source be opened to everyone, clearing a limit saved earlier', async () => {
      flags.accessControl = true
      await setAudience('jira', 'granted')
      flags.accessControl = false

      await setAudience('jira', 'everyone')
      expect(await defaultList()).toBeNull()
    })

    it('refuses to limit a source, which nothing would enforce', async () => {
      await expect(setAudience('jira', 'granted')).rejects.toMatchObject({
        detailCode: 'ENTERPRISE_PLAN_REQUIRED',
      })
    })
  })

  it('tells only admins who can use a source, whatever access they have themselves', async () => {
    expect((await statusFor(admin))?.audience).toBe('everyone')
    await setAudience('jira', 'granted')
    const created = await grant()
    await db
      .insert(accessGrantMember)
      .values({ id: generateId(), grantId: created.id, userId: adminId })

    const seen = await statusFor(admin)
    expect(seen?.withheld).toBeUndefined()
    expect(seen?.audience).toBe('granted')
    expect((await statusFor(memberSession))?.audience).toBeUndefined()
  })

  it('keeps both restrictions when two admins save different sources at once', async () => {
    await Promise.all([setAudience('jira', 'granted'), setAudience('google_drive', 'granted')])

    const list = await defaultList()
    expect(list).not.toContain('jira')
    expect(list).not.toContain('google_drive')
  })

  it('lists a withheld source as not approved to a member inside a workspace', async () => {
    const baseId = generateId()
    await db.insert(knowledgeBase).values({
      id: baseId,
      userId: adminId,
      workspaceId,
      name: 'Workspace search index',
      isSearchIndex: true,
    })
    try {
      await db.insert(knowledgeConnector).values({
        id: generateId(),
        knowledgeBaseId: baseId,
        connectorType: 'jira',
        sourceConfig: {},
        accessMode: 'admin',
      })
      const approvedFor = async (principal: SessionPrincipal) =>
        (
          await listSearchSources.execute({
            principal,
            input: {
              workspaceId,
              cursorRoute: { method: 'GET', path: '/api/knowledge/sim-search/sources' },
            },
          })
        ).sources.map((source) => source.approved)

      await db.insert(permissions).values({
        id: generateId(),
        userId: memberId,
        entityType: 'workspace',
        entityId: workspaceId,
        permissionType: 'read',
      })
      await setAudience('jira', 'everyone')
      expect(await approvedFor(memberSession)).toEqual([true])
      await setAudience('jira', 'granted')
      expect(await approvedFor(memberSession)).toEqual([false])
      expect(await approvedFor(admin)).toEqual([true])
    } finally {
      await db.delete(knowledgeBase).where(eq(knowledgeBase.id, baseId))
      await db.delete(permissions).where(eq(permissions.userId, memberId))
    }
  })

  it('refuses a group save whose source list was edited from an older one', async () => {
    const withoutSlack = LIVE_SEARCH_PROVIDER_IDS.filter((id) => id !== 'slack')
    const save = (
      base: PermissionGroupConfig['allowedSearchSources'],
      allowedSearchSources: PermissionGroupConfig['allowedSearchSources']
    ) =>
      updatePermissionGroup.execute({
        principal: admin,
        input: {
          organizationId,
          groupId: defaultGroupId,
          changes: {
            config: { allowedSearchSources },
            configBase: { allowedSearchSources: base },
          },
        },
      })
    await setAudience('jira', 'granted')

    await expect(save(null, withoutSlack)).rejects.toMatchObject({ code: 'conflict' })
    expect(await defaultList()).toEqual(LIVE_SEARCH_PROVIDER_IDS.filter((id) => id !== 'jira'))

    /** The same list in another order is not a change. */
    const current = LIVE_SEARCH_PROVIDER_IDS.filter((id) => id !== 'jira').reverse()
    const next = withoutSlack.filter((id) => id !== 'jira')
    await save(current, next)
    expect(await defaultList()).toEqual(next)
  })

  it('reports the default group’s source list inside a workspace another group governs', async () => {
    await setAudience('jira', 'granted')
    const groupId = generateId()
    await db.insert(permissionGroup).values({
      id: groupId,
      organizationId,
      name: 'Workspace group',
      createdBy: adminId,
      isDefault: false,
      config: { allowedOAuthApps: ['claude'] },
    })
    await db
      .insert(permissionGroupWorkspace)
      .values({ id: generateId(), permissionGroupId: groupId, organizationId, workspaceId })
    const readAccess = () =>
      readMemberEffectiveAccess.execute({
        principal: admin,
        input: { organizationId, userId: memberId, workspaceId },
      })
    const readSetting = async (key: string) =>
      (await readAccess()).settings.find((setting) => setting.key === key)

    const withheld = await readSetting('allowedSearchSources')
    expect(withheld).toMatchObject({ source: 'group', groupName: 'Everyone' })
    expect(withheld?.value).not.toContain('jira')
    expect(await readSetting('hideTablesTab')).toMatchObject({ groupName: 'Workspace group' })
    /** The workspace's own group limits OAuth apps there too, so its list is reported. */
    expect(await readSetting('allowedOAuthApps')).toMatchObject({
      groupName: 'Workspace group',
      value: ['claude'],
    })
    const holdersOf = async (item: string) =>
      (
        await listAccessItemHolders.execute({
          principal: admin,
          input: { organizationId, item, workspaceId },
        })
      ).groups
    expect(await holdersOf('search_source:jira')).toMatchObject([
      { permissionGroupId: defaultGroupId, state: 'requestable' },
    ])
    expect(await holdersOf('oauth_app:cursor')).toMatchObject([
      { permissionGroupId: groupId, state: 'requestable' },
    ])

    const { id: grantId } = await grant()
    expect(await readSetting('allowedSearchSources')).toMatchObject({ source: 'grant' })
    expect((await readAccess()).grants).toMatchObject([
      {
        grantId,
        items: expect.arrayContaining([{ key: 'search_source:jira', outcome: 'lifted' }]),
      },
    ])
  })

  it('does not turn a source back on when its audience is changed from a stale page', async () => {
    await expect(setAudience('gitlab', 'everyone')).rejects.toMatchObject({ code: 'conflict' })
    expect((await statusFor(admin, 'gitlab'))?.approved).toBe(false)
  })

  it('keeps a group change committed while the audience was being saved', async () => {
    const edited = createDeferred<number>()
    const release = createDeferred<void>()
    const otherEdit = db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, organizationId)
      await tx
        .update(permissionGroup)
        .set({ config: { hideTablesTab: true } })
        .where(eq(permissionGroup.id, defaultGroupId))
      const [{ pid }] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
      edited.resolve(pid)
      await release.promise
    })
    const pid = await edited.promise
    const save = setAudience('jira', 'granted')
    try {
      await expect
        .poll(async () => {
          const [{ waiting }] = await db.execute<{ waiting: boolean }>(
            sql`select exists (select 1 from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))) as waiting`
          )
          return waiting
        })
        .toBe(true)
    } finally {
      release.resolve()
      await Promise.all([otherEdit, save])
    }

    const [group] = await db
      .select({ config: permissionGroup.config })
      .from(permissionGroup)
      .where(eq(permissionGroup.id, defaultGroupId))
    expect(group?.config).toMatchObject({ hideTablesTab: true })
    expect(await defaultList()).not.toContain('jira')
  })

  describe('disconnecting accounts while limiting a source', () => {
    const gmailIds = [credentialId, secondCredentialId, otherCredentialId]
    const limitGmail = (audience: 'everyone' | 'granted' = 'granted') =>
      approveSearchIntegration.execute({
        principal: admin,
        input: {
          organizationId,
          connectorType: 'gmail',
          approved: true,
          audience,
          disconnectAccounts: true,
        },
      })
    const withoutGrant = async () =>
      (
        await readSearchIntegrationAccounts.execute({
          principal: admin,
          input: { organizationId, connectorType: 'gmail', owners: 'without_grant' },
        })
      ).people
    const connected = async () =>
      (
        await db
          .select({ id: credential.id })
          .from(credential)
          .where(and(inArray(credential.id, gmailIds), eq(credential.managedOauthStatus, 'active')))
      )
        .map((row) => row.id)
        .sort()

    beforeAll(async () => {
      await db
        .insert(organizationSearchIntegration)
        .values({ organizationId, connectorType: 'gmail', approved: true })
    })

    afterEach(async () => {
      await db
        .update(credential)
        .set({ managedOauthStatus: 'active', revokedAt: null })
        .where(inArray(credential.id, gmailIds))
    })

    it('keeps the accounts of people with a grant and disconnects the rest', async () => {
      expect(await withoutGrant()).toBe(2)
      await grant({ items: ['search_source:gmail'] })
      expect(await withoutGrant()).toBe(1)

      await limitGmail()
      expect(await connected()).toEqual([credentialId, secondCredentialId].sort())
      expect(await defaultList()).not.toContain('gmail')
      expect(await connectedSources()).toContain('gmail')
    })

    it('counts no one as holding the source through a grant that has ended or gives another one', async () => {
      const ended = await grant({ items: ['search_source:gmail'] })
      await db
        .update(accessGrantMember)
        .set({ endsAt: new Date(Date.now() - 1000) })
        .where(eq(accessGrantMember.grantId, ended.id))
      await grant({ items: ['search_source:jira'] })
      expect(await withoutGrant()).toBe(2)

      await limitGmail()
      expect(await connected()).toEqual([])
    })

    it('keeps the account of someone whose directory group holds the grant, while they are active', async () => {
      const created = await grant({ items: ['search_source:gmail'] })
      await db.delete(accessGrantMember).where(eq(accessGrantMember.grantId, created.id))
      const directory = await addDirectoryMember(memberId)
      await db
        .insert(accessGrantDirectoryGroup)
        .values({ grantId: created.id, scimGroupId: directory.groupId })
      try {
        expect(await withoutGrant()).toBe(1)
        await db
          .update(scimUser)
          .set({ active: false })
          .where(eq(scimUser.id, directory.scimUserId))
        expect(await withoutGrant()).toBe(2)
      } finally {
        await directory.remove()
      }
    })

    it('disconnects no one when the source is being opened, or cannot be limited', async () => {
      await expect(limitGmail('everyone')).rejects.toMatchObject({ code: 'validation' })
      await db.delete(permissionGroup).where(eq(permissionGroup.id, defaultGroupId))
      await expect(limitGmail()).rejects.toMatchObject({ code: 'validation' })
      expect(await connected()).toEqual([...gmailIds].sort())
    })
  })
})
