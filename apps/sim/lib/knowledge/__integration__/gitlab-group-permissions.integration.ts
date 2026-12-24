/** GitLab group Search: the ordered permission-boundary chain against one group source. */
import { db } from '@sim/db'
import { knowledgeBase, knowledgeConnector } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import {
  createGitlabGroupFixture,
  type GitlabGroupIds,
  type GitlabGroupState,
} from '@/lib/knowledge/__integration__/gitlab-group.test-helpers'

const transport = vi.hoisted(() => ({
  origin: '',
  paths: [] as string[],
  admissionFailure: undefined as Error | undefined,
  admissionFailurePath: undefined as string | undefined,
}))
vi.mock('@/lib/core/security/input-validation.server', async (original) => {
  const module = await original<typeof import('@/lib/core/security/input-validation.server')>()
  return {
    ...module,
    secureFetchWithValidation: async (url: string, options: RequestInit) => {
      const target = new URL(url)
      if (target.hostname !== 'gitlab.fixture.test')
        throw new Error('Unexpected fixture destination')
      if (
        transport.admissionFailure &&
        (!transport.admissionFailurePath || target.pathname === transport.admissionFailurePath)
      )
        throw transport.admissionFailure
      transport.paths.push(target.pathname)
      return fetch(`${transport.origin}${target.pathname}${target.search}`, options)
    },
  }
})

import { env } from '@/lib/core/config/env'
import { OutboundAdmissionError } from '@/lib/core/network/admission'
import {
  currentOutboundOrganization,
  runWithOutboundOrganization,
} from '@/lib/core/network/context.server'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { updateKnowledgeConnectorAccess } from '@/lib/knowledge/application/connector-access'
import { createKnowledgeConnector } from '@/lib/knowledge/application/connectors'
import {
  loadConnectorPermissionSnapshot,
  readConnectorPermissionGrants,
} from '@/lib/knowledge/connectors/permission-store'
import { searchLiveKnowledge } from '@/lib/knowledge/live/application'
import { decodeLiveReference } from '@/lib/knowledge/search/live-reference'
import { updateManagedSearchSource } from '@/ee/sim-search/application/manage-search-sources'
import {
  readSearchSourcePermissions,
  replaceSearchSourcePermissions,
} from '@/ee/sim-search/application/source-permissions'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

describe('GitLab group Search permission boundary', () => {
  let ids: GitlabGroupIds
  let sourceId: string
  let legacyId: string
  let moved = false
  let failedDiscovery = false
  let added = false
  let confidential = false
  let providerState = 'healthy'
  let nativeGroup = false
  let groupCode: 'advanced' | 'exact' | undefined
  let rejectOriginalToken = false
  const state: GitlabGroupState = {
    get ids() {
      return ids
    },
    set ids(value) {
      ids = value
    },
    get sourceId() {
      return sourceId
    },
    set sourceId(value) {
      sourceId = value
    },
    get legacyId() {
      return legacyId
    },
    set legacyId(value) {
      legacyId = value
    },
    get moved() {
      return moved
    },
    get failedDiscovery() {
      return failedDiscovery
    },
    get added() {
      return added
    },
    get confidential() {
      return confidential
    },
    get providerState() {
      return providerState
    },
    get nativeGroup() {
      return nativeGroup
    },
    get groupCode() {
      return groupCode
    },
    get rejectOriginalToken() {
      return rejectOriginalToken
    },
    largeProjectCount: 50_000,
  }
  let aliceLegacyResult: { documentId: string } | undefined
  const { checks, token, rotatedToken, principal, config, permissions, search, read, replace } =
    createGitlabGroupFixture(state, transport, 'GITLAB_GROUP_PERMISSIONS_REPORT_PATH')

  it('uses canonical workspace ownership for admission without requiring an egress gateway', async () => {
    const previousLimits = env.OUTBOUND_REQUEST_LIMITS
    Object.assign(env, {
      OUTBOUND_REQUEST_LIMITS: JSON.stringify([
        {
          organizationId: ids.organizationId,
          origin: 'https://gitlab.fixture.test',
          requestsPerMinute: 60,
        },
      ]),
    })
    try {
      await runWithOutboundOrganization('different-caller', async () => {
        expect(
          await withResourceOutboundScope({ workspaceId: ids.workspaceId }, async () =>
            currentOutboundOrganization()
          )
        ).toBe(ids.organizationId)
        expect(currentOutboundOrganization()).toBe('different-caller')
        await expect(
          withResourceOutboundScope({ workspaceId: generateId() }, async () =>
            currentOutboundOrganization()
          )
        ).rejects.toMatchObject({ code: 'MISSING_SCOPE' })
      })
    } finally {
      Object.assign(env, { OUTBOUND_REQUEST_LIMITS: previousLimits })
    }
    checks.push('Admission uses canonical workspace ownership even without a gateway')
  })

  it('keeps connection settings usable without scheduling ingestion or bypassing permission scope', async () => {
    const update = (sourceConfig?: Record<string, unknown>) =>
      updateKnowledgeConnectorAccess.execute({
        principal: { kind: 'session', userId: ids.aliceId, sessionId: 'fixture-session' },
        input: {
          knowledgeBaseId: ids.knowledgeBaseId,
          connectorId: sourceId,
          assertedOrganizationId: ids.organizationId,
          accessMode: 'admin',
          ...(sourceConfig ? { sourceConfig } : {}),
        },
      })
    expect((await update()).changed).toBe(false)
    await update({ ...config, group: '%74eam', issueState: 'opened' })
    const [saved] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, sourceId))
    expect(saved?.nextSyncAt).toBeNull()
    expect(saved?.nextMemberSyncAt).toBeNull()
    for (const state of ['revoked', 'renamed']) {
      providerState = state
      try {
        await expect(update()).rejects.toMatchObject({ code: 'validation' })
      } finally {
        providerState = 'healthy'
      }
    }

    for (const changedScope of [
      { ...config, group: 'another-group' },
      { ...config, includeSubgroups: 'true' },
      { host: config.host, scope: 'project', project: '11' },
    ]) {
      await expect(update(changedScope)).rejects.toMatchObject({ code: 'validation' })
    }
    const [unchanged] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, sourceId))
    expect(unchanged).toEqual(saved)
    expect(
      await readSearchSourcePermissions.execute({
        principal: principal(ids.aliceId),
        input: { organizationId: ids.organizationId, sourceId },
      })
    ).toEqual({ revision: 1 })
    expect((await search(ids.aliceId)).results.length).toBeGreaterThan(0)
    checks.push('Connection settings preserve live-only scheduling and canonical permission scope')
  })

  it('rejects dot-segment group identifiers before sending the token', async () => {
    for (const group of ['.', '..', '%2e', '%2e%2e', '.%2e', '%2e.']) {
      const requests = transport.paths.length
      await expect(
        createKnowledgeConnector.execute({
          principal: principal(ids.aliceId),
          input: {
            knowledgeBaseId: ids.knowledgeBaseId,
            assertedOrganizationId: ids.organizationId,
            connectorType: 'gitlab',
            accessMode: 'admin',
            apiKey: token,
            sourceConfig: { ...config, group },
            permissionConfig: { ...permissions(), mode: 'csv' },
            syncIntervalMinutes: 60,
          },
        })
      ).rejects.toMatchObject({ code: 'validation' })
      expect(transport.paths).toHaveLength(requests)
    }
    checks.push('Invalid group IDs fail before provider requests')
  })

  it('separates readers by project and rejects cross-project reads', async () => {
    const alice = await search(ids.aliceId)
    const bob = await search(ids.bobId)
    expect(alice.results.length).toBeGreaterThan(0)
    expect(bob.results.length).toBeGreaterThan(0)
    expect(
      new Set(alice.results.map((row) => decodeLiveReference(row.documentId).container))
    ).toEqual(new Set(['11']))
    expect(
      new Set(bob.results.map((row) => decodeLiveReference(row.documentId).container))
    ).toEqual(new Set(['12']))
    const first = alice.results[0]
    if (!first) throw new Error('Missing allowed fixture result')
    expect((await read(ids.aliceId, first.documentId)).chunks.length).toBeGreaterThan(0)
    await expect(read(ids.bobId, first.documentId)).rejects.toMatchObject({ code: 'not_found' })
    expect((await search(ids.aliceId, '12')).results).toEqual([])
    expect((await search(ids.aliceId, '99')).results).toEqual([])
    confidential = true
    expect((await search(ids.aliceId)).results).toEqual([])
    await expect(read(ids.aliceId, first.documentId)).rejects.toMatchObject({ code: 'not_found' })
    confidential = false
    moved = true
    expect((await search(ids.aliceId)).results).toEqual([])
    moved = false
    for (const [state, status] of [
      ['search-token-expired', 'reconnect'],
      ['search-rate-limited', 'rate_limited'],
    ]) {
      providerState = state
      const requests = transport.paths.length
      try {
        const failed = await search(ids.aliceId)
        expect(failed.results).toEqual([])
        expect(failed.live?.accounts[0]?.status).toBe(status)
        expect(
          transport.paths.slice(requests).filter((path) => path.endsWith('/search'))
        ).toHaveLength(1)
      } finally {
        providerState = 'healthy'
      }
    }
    checks.push('Per-project identity, reference, confidentiality and moved-project isolation')
  })

  it('atomically discovers new projects and enforces revocation without touching the existing source', async () => {
    const initial = await search(ids.aliceId)
    const first = initial.results[0]
    if (!first) throw new Error('Missing allowed fixture result')
    const [legacy] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, legacyId))
    added = true
    expect(await replace(1, true)).toEqual({ revision: 2 })
    expect(
      await readConnectorPermissionGrants(
        sourceId,
        1,
        ['project:11'],
        `u:${ids.bobId}@fixture.test`
      )
    ).toEqual(new Set())
    expect(
      await readConnectorPermissionGrants(
        sourceId,
        2,
        ['project:11'],
        `u:${ids.bobId}@fixture.test`
      )
    ).toEqual(new Set(['project:11']))
    expect((await search(ids.aliceId, '13')).results.length).toBeGreaterThan(0)
    expect((await search(ids.aliceId, '11')).results).toEqual([])
    await expect(read(ids.aliceId, first.documentId)).rejects.toMatchObject({ code: 'not_found' })
    expect((await search(ids.bobId, '11')).results.length).toBeGreaterThan(0)
    const [unchanged] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, legacyId))
    expect(unchanged).toEqual(legacy)
    const legacyRevision = await readSearchSourcePermissions.execute({
      principal: principal(ids.aliceId),
      input: { organizationId: ids.organizationId, sourceId: legacyId },
    })
    expect(legacyRevision).toEqual({ revision: 1 })
    aliceLegacyResult = (await search(ids.aliceId, '11', undefined, 20, legacyId)).results[0]
    expect(aliceLegacyResult).toBeDefined()
    await replaceSearchSourcePermissions.execute({
      principal: principal(ids.aliceId),
      input: {
        organizationId: ids.organizationId,
        sourceId: legacyId,
        expectedRevision: 1,
        permissions: permissions(true),
      },
    })
    expect((await search(ids.aliceId, '11', undefined, 20, legacyId)).results).toEqual([])
    expect((await search(ids.bobId, '11', undefined, 20, legacyId)).results.length).toBeGreaterThan(
      0
    )
    expect(
      await readSearchSourcePermissions.execute({
        principal: principal(ids.aliceId),
        input: {
          organizationId: ids.organizationId,
          sourceId,
        },
      })
    ).toEqual({ revision: 2 })
    checks.push('Atomic group refresh, revocation and existing source preservation')
  })

  it('leaves a source out of the searches of a reader its uploaded permissions no longer grant', async () => {
    const accounts = async (userId: string) =>
      (
        await searchLiveKnowledge.execute({
          principal: principal(userId),
          input: {
            organizationId: ids.organizationId,
            query: 'Atlas',
            topK: 20,
            filters: { source: 'gitlab' },
            resultSecretRegistry: new ResolvedSecretTraceRegistry(),
          },
        })
      ).live?.accounts ?? []
    const alice = await accounts(ids.aliceId)
    expect(alice.map((account) => account.accountId)).toEqual([`gitlab-source:${sourceId}`])
    expect(alice.every((account) => account.status === 'ok')).toBe(true)
    expect(new Set((await accounts(ids.bobId)).map((account) => account.accountId))).toEqual(
      new Set([`gitlab-source:${sourceId}`, `gitlab-source:${legacyId}`])
    )
    if (!aliceLegacyResult) throw new Error('Missing result found before revocation')
    await expect(read(ids.aliceId, aliceLegacyResult.documentId)).rejects.toThrow(
      'This GitLab source is not available to your account.'
    )
    checks.push('Sources granting the reader nothing are left out of their searches')
  })

  it('keeps permission updates retryable and preserves grants when outbound admission is unavailable', async () => {
    const snapshot = await loadConnectorPermissionSnapshot(sourceId)
    for (const status of [429, 503] as const) {
      transport.admissionFailure = new OutboundAdmissionError(1000, status)
      try {
        await expect(replace(2)).rejects.toMatchObject({ code: 'unavailable' })
        await expect(
          updateKnowledgeConnectorAccess.execute({
            principal: { kind: 'session', userId: ids.aliceId, sessionId: 'fixture-session' },
            input: {
              knowledgeBaseId: ids.knowledgeBaseId,
              connectorId: sourceId,
              assertedOrganizationId: ids.organizationId,
              accessMode: 'admin',
            },
          })
        ).rejects.toMatchObject({ code: 'unavailable' })
      } finally {
        transport.admissionFailure = undefined
      }
      expect(await loadConnectorPermissionSnapshot(sourceId)).toEqual(snapshot)
      expect((await search(ids.bobId, '11')).results.length).toBeGreaterThan(0)
    }
    checks.push('Admission failures remain retryable without replacing source permissions')
  })

  it('preserves all grants on discovery failure and admits only one concurrent revision', async () => {
    failedDiscovery = true
    await expect(replace(2)).rejects.toMatchObject({ code: 'validation' })
    failedDiscovery = false
    expect((await search(ids.bobId, '11')).results.length).toBeGreaterThan(0)
    const results = await Promise.allSettled([replace(2), replace(2)])
    expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((row) => row.status === 'rejected')).toHaveLength(1)
    expect(results.find((row) => row.status === 'rejected')).toMatchObject({
      reason: { code: 'conflict' },
    })
    expect(results.find((row) => row.status === 'fulfilled')).toMatchObject({
      value: { revision: 3 },
    })
    expect(
      await readSearchSourcePermissions.execute({
        principal: principal(ids.aliceId),
        input: {
          organizationId: ids.organizationId,
          sourceId,
        },
      })
    ).toEqual({ revision: 3 })
    checks.push('Failure atomicity and concurrent revision protection')
  })

  it('continues through all permitted project pages without gaps and rejects stale cursors', async () => {
    const documents: string[] = []
    let cursor: string | undefined
    let firstCursor: string | undefined
    for (let page = 0; page < 10; page += 1) {
      const result = await search(ids.aliceId, undefined, cursor, 2)
      for (const row of result.results) {
        const ref = decodeLiveReference(row.documentId)
        documents.push(`${ref.container}:${ref.id}`)
      }
      cursor = result.live?.accounts[0]?.nextCursor
      firstCursor ??= cursor
      if (!cursor) break
    }
    expect(documents.sort()).toEqual(['11:1', '11:2', '11:3', '13:1', '13:2', '13:3'])
    expect(firstCursor).toBeTruthy()
    await replace(3)
    const stale = await search(ids.aliceId, undefined, firstCursor, 2)
    expect(stale.results).toEqual([])
    expect(stale.live?.accounts[0]?.status).not.toBe('ok')
    checks.push('Complete bounded pagination and stale continuation rejection')
  })

  it('rejects group scope for ordinary knowledge base ingestion', async () => {
    const knowledgeBaseId = generateId()
    await db.insert(knowledgeBase).values({
      id: knowledgeBaseId,
      userId: ids.aliceId,
      workspaceId: ids.workspaceId,
      name: 'Ordinary KB fixture',
    })
    await expect(
      createKnowledgeConnector.execute({
        principal: principal(ids.aliceId),
        input: {
          knowledgeBaseId,
          assertedWorkspaceId: ids.workspaceId,
          connectorType: 'gitlab',
          accessMode: 'admin',
          apiKey: token,
          sourceConfig: config,
          permissionConfig: { ...permissions(), mode: 'csv' },
          syncIntervalMinutes: 60,
        },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    checks.push('Search-only group scope and unchanged knowledge base ingestion')
  })

  it('keeps group updates restricted to organization admins', async () => {
    await expect(
      replaceSearchSourcePermissions.execute({
        principal: principal(ids.bobId),
        input: {
          organizationId: ids.organizationId,
          sourceId,
          expectedRevision: 4,
          permissions: permissions(),
        },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    checks.push('Organization administration boundary')
  })

  it.each(['team', '7'])(
    'refreshes renamed groups only when saved scope %s still matches',
    async (group) => {
      const { connector } = await createKnowledgeConnector.execute({
        principal: principal(ids.aliceId),
        input: {
          knowledgeBaseId: ids.knowledgeBaseId,
          assertedOrganizationId: ids.organizationId,
          connectorType: 'gitlab',
          accessMode: 'admin',
          apiKey: token,
          sourceConfig: { ...config, group },
          permissionConfig: { ...permissions(), mode: 'csv' },
          syncIntervalMinutes: 60,
        },
      })
      const before = await loadConnectorPermissionSnapshot(connector.id)
      providerState = 'renamed'
      try {
        const refresh = replaceSearchSourcePermissions.execute({
          principal: principal(ids.aliceId),
          input: {
            organizationId: ids.organizationId,
            sourceId: connector.id,
            expectedRevision: 1,
            permissions: permissions(false, 'renamed-team'),
          },
        })
        if (group === 'team') {
          await expect(refresh).rejects.toMatchObject({ code: 'validation' })
          expect(await loadConnectorPermissionSnapshot(connector.id)).toEqual(before)
          providerState = 'healthy'
        } else {
          expect(await refresh).toEqual({ revision: 2 })
        }
        const results = (await search(ids.aliceId, '11', undefined, 20, connector.id)).results
        expect(results.length).toBeGreaterThan(0)
        const first = results[0]
        if (!first) throw new Error('Missing allowed fixture result')
        expect((await read(ids.aliceId, first.documentId)).chunks.length).toBeGreaterThan(0)
        expect((await search(ids.bobId, '11', undefined, 20, connector.id)).results).toEqual([])
        checks.push(`Renamed group refresh preserves permissions for configured scope ${group}`)
      } finally {
        providerState = 'healthy'
        await db.delete(knowledgeConnector).where(eq(knowledgeConnector.id, connector.id))
      }
    }
  )

  it('uses group search while preserving project grants, confidentiality and continuations', async () => {
    nativeGroup = true
    const requests = transport.paths.length
    try {
      const found: string[] = []
      let cursor: string | undefined
      for (let page = 0; page < 5; page += 1) {
        const result = await search(ids.aliceId, undefined, cursor, 2)
        found.push(
          ...result.results.map((row) => {
            const ref = decodeLiveReference(row.documentId)
            return `${ref.container}:${ref.id}`
          })
        )
        cursor = result.live?.accounts[0]?.nextCursor
        if (!cursor) break
      }
      expect(cursor).toBeUndefined()
      expect(found).toEqual(['11:1', '13:1'])
      const paths = transport.paths.slice(requests)
      expect(paths.filter((path) => path === '/api/v4/groups/7/search').length).toBeGreaterThan(0)
      expect(paths.filter((path) => /^\/api\/v4\/projects\/\d+\/search$/.test(path))).toEqual([])
      checks.push(
        'Native group search filters forbidden, confidential and unconfigured projects across pages'
      )
    } finally {
      nativeGroup = false
    }
  })

  it('shares the live token identity check across distinct permitted projects', async () => {
    nativeGroup = true
    const before = transport.paths.length
    try {
      const result = await search(ids.aliceId, undefined, undefined, 20)
      expect(
        new Set(result.results.map((row) => decodeLiveReference(row.documentId).container))
      ).toEqual(new Set(['11', '13']))
      const requests = transport.paths.slice(before)
      expect(requests.filter((path) => path === '/api/v4/user')).toHaveLength(1)
      expect(requests.filter((path) => /^\/api\/v4\/projects\/(11|13)$/.test(path))).toHaveLength(2)
      checks.push('One live identity read across independently verified project grants')
    } finally {
      nativeGroup = false
    }
  })

  it('keeps GitLab link reads retryable when project lookup admission is unavailable', async () => {
    const { connector } = await createKnowledgeConnector.execute({
      principal: principal(ids.aliceId),
      input: {
        knowledgeBaseId: ids.knowledgeBaseId,
        assertedOrganizationId: ids.organizationId,
        connectorType: 'gitlab',
        accessMode: 'admin',
        apiKey: token,
        sourceConfig: { ...config, contentTypes: 'repo' },
        permissionConfig: { ...permissions(), mode: 'csv' },
        syncIntervalMinutes: 60,
      },
    })
    const url = 'https://gitlab.fixture.test/team/a/-/blob/main/atlas.md'
    try {
      expect(JSON.stringify(await read(ids.aliceId, url))).toContain('Atlas code content')
      transport.admissionFailurePath = '/api/v4/projects/team%2Fa'
      for (const [status, message] of [
        [429, 'The connection is busy. Try again shortly.'],
        [503, 'Connection request admission is temporarily unavailable.'],
      ] as const) {
        transport.admissionFailure = new OutboundAdmissionError(2500, status)
        await expect(read(ids.aliceId, url)).rejects.toMatchObject({
          name: 'LiveReadError',
          message,
          retryable: true,
          retryAfterSeconds: 3,
        })
      }
      transport.admissionFailure = undefined
      expect(JSON.stringify(await read(ids.aliceId, url))).toContain('Atlas code content')
      checks.push('Admission outages during project lookup do not become missing GitLab links')
    } finally {
      transport.admissionFailure = undefined
      transport.admissionFailurePath = undefined
      await db.delete(knowledgeConnector).where(eq(knowledgeConnector.id, connector.id))
    }
  })

  it('continues supported group searches when code and wiki require project search', async () => {
    const { connector } = await createKnowledgeConnector.execute({
      principal: principal(ids.aliceId),
      input: {
        knowledgeBaseId: ids.knowledgeBaseId,
        assertedOrganizationId: ids.organizationId,
        connectorType: 'gitlab',
        accessMode: 'admin',
        apiKey: token,
        sourceConfig: { ...config, contentTypes: 'all' },
        permissionConfig: { ...permissions(), mode: 'csv' },
        syncIntervalMinutes: 60,
      },
    })
    // With every group search refused, the first page still searches the reader's projects.
    const refused = await search(ids.aliceId, undefined, undefined, 20, connector.id, 'all')
    expect(refused.results.map((row) => decodeLiveReference(row.documentId).kind)).toContain(
      'issues'
    )
    // A refused fork option is left out for an hour, so the backend that accepts it goes first.
    // Collections whose group search was refused beside an answered one start project by project
    // on later searches, so their project results can share the page with the group's code.
    for (const backend of ['exact', 'advanced'] as const) {
      groupCode = backend
      try {
        const code = await search(ids.aliceId, undefined, undefined, 20, connector.id, 'all')
        expect(code.results.map((row) => decodeLiveReference(row.documentId).kind)).toContain(
          'code'
        )
      } finally {
        groupCode = undefined
      }
    }
    nativeGroup = true
    const requests = transport.paths.length
    try {
      const kinds: string[] = []
      let cursor: string | undefined
      for (let page = 0; page < 12; page += 1) {
        const result = await search(ids.aliceId, undefined, cursor, 20, connector.id, 'all')
        kinds.push(...result.results.map((row) => decodeLiveReference(row.documentId).kind ?? ''))
        cursor = result.live?.accounts[0]?.nextCursor
        if (!cursor) break
      }
      expect(cursor).toBeUndefined()
      expect(kinds).toContain('code')
      expect(kinds).toContain('issues')
      expect(
        transport.paths.slice(requests).filter((path) => path === '/api/v4/groups/7/search').length
      ).toBeGreaterThan(0)
      checks.push(
        'Unsupported group scopes do not starve supported scopes or spend the first page',
        'Group code search works with advanced search and keeps forks with exact code search'
      )
    } finally {
      nativeGroup = false
    }
  })

  it('reports the group search result window as partial instead of offering an empty next page', async () => {
    const snapshot = await loadConnectorPermissionSnapshot(sourceId)
    if (!snapshot) throw new Error('Missing group fixture')
    const cursor = `g1.${Buffer.from(
      JSON.stringify({
        revision: snapshot.revision,
        pageSize: 2,
        kinds: ['issues'],
        nextKind: 0,
        capped: false,
        positions: [{ mode: 'group', projectIndex: 0, page: 5000 }],
      })
    ).toString('base64url')}`
    nativeGroup = true
    try {
      const result = await search(ids.aliceId, undefined, cursor, 2)
      expect(result.results).toHaveLength(2)
      expect(result.live?.accounts[0]?.status).toBe('partial')
      expect(result.live?.accounts[0]?.nextCursor).toBeUndefined()
      checks.push('Search window returns authorized results with explicit partial coverage')
    } finally {
      nativeGroup = false
    }
  })

  it('rotates the Search token atomically while retaining grants and rejecting stale revisions', async () => {
    const before = await loadConnectorPermissionSnapshot(sourceId)
    if (!before) throw new Error('Missing group fixture')
    const [previous] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, sourceId))
    const input = {
      organizationId: ids.organizationId,
      sourceId,
      updates: {
        apiKey: rotatedToken,
        permissionConfig: {
          provider: 'gitlab' as const,
          mode: 'csv' as const,
          expectedRevision: before.revision,
        },
      },
    }
    const updated = await updateManagedSearchSource.execute({
      principal: principal(ids.aliceId),
      input,
    })
    expect(updated.connector.id).toBe(sourceId)
    expect(JSON.stringify(updated)).not.toContain(rotatedToken)
    const after = await loadConnectorPermissionSnapshot(sourceId)
    expect(after).toMatchObject({
      revision: before.revision + 1,
      metadata: before.metadata,
      payload: before.payload,
    })
    const [saved] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, sourceId))
    expect(saved?.encryptedApiKey).not.toBe(previous?.encryptedApiKey)
    expect(saved?.nextSyncAt).toBeNull()
    expect(saved?.nextMemberSyncAt).toBeNull()
    rejectOriginalToken = true
    try {
      const alice = await search(ids.aliceId, '11')
      const aliceAdditional = await search(ids.aliceId, '13')
      const bob = await search(ids.bobId, '12')
      expect(
        new Set(
          [...alice.results, ...aliceAdditional.results].map(
            (row) => decodeLiveReference(row.documentId).container
          )
        )
      ).toEqual(new Set(['11', '13']))
      expect(
        new Set(bob.results.map((row) => decodeLiveReference(row.documentId).container))
      ).toEqual(new Set(['12']))
      const first = alice.results[0]
      if (!first) throw new Error('Missing authorized result after token rotation')
      expect((await read(ids.aliceId, first.documentId)).chunks.length).toBeGreaterThan(0)
      await expect(read(ids.bobId, first.documentId)).rejects.toMatchObject({ code: 'not_found' })
      await expect(
        updateManagedSearchSource.execute({ principal: principal(ids.aliceId), input })
      ).rejects.toMatchObject({ code: 'conflict' })
      expect(await loadConnectorPermissionSnapshot(sourceId)).toEqual(after)
      const [unchanged] = await db
        .select()
        .from(knowledgeConnector)
        .where(eq(knowledgeConnector.id, sourceId))
      expect(unchanged).toEqual(saved)
    } finally {
      rejectOriginalToken = false
    }
    checks.push(
      'Search source token rotation preserves grants and rejects stale revisions atomically'
    )
  })
})
