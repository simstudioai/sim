/** GitLab group Search: a complete 50,000-project group and its over-bound rediscovery. */
import { createPersonalApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { describe, expect, it, vi } from 'vitest'
import {
  createGitlabGroupFixture,
  type GitlabGroupIds,
  type GitlabGroupState,
} from '@/lib/knowledge/__integration__/gitlab-group.test-helpers'

const transport = vi.hoisted(() => ({
  origin: '',
  paths: [] as string[],
  pages: [] as number[],
  elapsed: 0,
  slices: [] as number[],
  inconsistentPage: false,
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
      if (target.pathname === '/api/v4/groups/8') {
        if (target.searchParams.get('with_projects') !== 'false')
          throw new Error('Unbounded project details')
        transport.slices.push(transport.elapsed)
      }
      if (target.pathname === '/api/v4/groups/8/projects') {
        const page = Number(target.searchParams.get('page') ?? 1)
        transport.pages.push(page)
        transport.elapsed += page % 2 ? 2100 : 3150
        if (transport.inconsistentPage && page === 60)
          return Response.json([], { headers: { 'x-page': '61' } })
      }
      transport.paths.push(target.pathname)
      return fetch(`${transport.origin}${target.pathname}${target.search}`, options)
    },
  }
})

import { loadConnectorPermissionGroupTokens } from '@/lib/knowledge/access/connector-permissions'
import { createKnowledgeConnector } from '@/lib/knowledge/application/connectors'
import {
  readSourceDiscovery,
  startSourceDiscovery,
} from '@/lib/knowledge/application/source-discovery'
import {
  hasConnectorPermissionGrant,
  loadConnectorPermissionSnapshot,
} from '@/lib/knowledge/connectors/permission-store'
import { decodeLiveReference } from '@/lib/knowledge/search/live-reference'
import {
  completeSearchSourcePermissionImport,
  createSearchSourcePermissionImport,
  putSearchSourcePermissionImportPart,
} from '@/ee/sim-search/application/source-permission-imports'
import { replaceSearchSourcePermissions } from '@/ee/sim-search/application/source-permissions'

describe('GitLab group Search permission boundary', () => {
  let ids: GitlabGroupIds
  let sourceId: string
  let legacyId: string
  let largeProjectCount = 50_000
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
    get largeProjectCount() {
      return largeProjectCount
    },
    moved: false,
    failedDiscovery: false,
    added: false,
    confidential: false,
    providerState: 'healthy',
    nativeGroup: false,
    groupCode: undefined,
    rejectOriginalToken: false,
  }

  const { checks, token, principal, config, search, read } = createGitlabGroupFixture(
    state,
    transport,
    'GITLAB_GROUP_LARGE_REPORT_PATH'
  )

  async function waitForDiscovery(id: string) {
    const input = { organizationId: ids.organizationId, discoveryId: id }
    let finished = 0
    return vi.waitFor(
      async () => {
        const status = await readSourceDiscovery.execute({
          principal: principal(ids.aliceId),
          input,
        })
        if (status.status === 'pending') {
          finished = Math.max(finished, status.projects)
          throw new Error('Waiting for GitLab')
        }
        expect(finished).toBeGreaterThan(0)
        return status
      },
      { interval: 20, timeout: 60_000 }
    )
  }

  it('connects a complete large group and preserves its grants when the next discovery exceeds the bound', async () => {
    const grantRows = Array.from({ length: 50_000 }, (_, index) => {
      const path = `large/project-${String(index).padStart(5, '0')}-permission-fixture`
      return `${path},1\n${path},3\n${path},4`
    }).join('\n')
    const uploads = {
      provider: 'gitlab' as const,
      userMapping: {
        filename: 'users.csv',
        content: `user_id,email\n1,${ids.aliceId}@fixture.test\n2,${ids.bobId}@fixture.test\n3,third@fixture.test\n4,fourth@fixture.test`,
      },
      projectPermissions: {
        filename: 'permissions.csv',
        content: `project_path,user_id\n${grantRows}`,
      },
    }
    const started = performance.now()
    const actor = principal(ids.aliceId)
    const organizationId = ids.organizationId
    const now = Date.now
    const simulateLatency = () =>
      vi.spyOn(Date, 'now').mockImplementation(() => now() + transport.elapsed)
    const clock = simulateLatency()
    const sourceConfig = { ...config, group: '8' }
    const setup = await startSourceDiscovery.execute({
      principal: actor,
      input: { organizationId, setup: { apiKey: token, mode: 'csv', sourceConfig } },
    })
    expect(setup.status).toBe('pending')
    if (!setup.discoveryId) throw new Error('Missing discovery ID')
    await expect(
      readSourceDiscovery.execute({
        principal: createPersonalApiKeyPrincipal({ userId: ids.aliceId, keyId: 'different' }),
        input: { organizationId, discoveryId: setup.discoveryId },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    const ready = await waitForDiscovery(setup.discoveryId)
    expect(ready).toMatchObject({ status: 'ready', projects: 50_000 })
    expect(transport.elapsed).toBeGreaterThan(20 * 60_000)
    expect(transport.pages).toEqual(Array.from({ length: 501 }, (_, i) => i + 1))
    expect(transport.slices.length).toBeGreaterThan(1)
    for (const [i, start] of transport.slices.entries()) {
      expect((transport.slices[i + 1] ?? transport.elapsed) - start).toBeLessThan(540_000)
    }
    const { connector } = await createKnowledgeConnector.execute({
      principal: principal(ids.aliceId),
      input: {
        knowledgeBaseId: ids.knowledgeBaseId,
        assertedOrganizationId: ids.organizationId,
        connectorType: 'gitlab',
        accessMode: 'admin',
        apiKey: token,
        sourceConfig,
        permissionConfig: { ...uploads, mode: 'csv', discoveryId: setup.discoveryId },
        syncIntervalMinutes: 60,
      },
    })
    clock.mockRestore()
    expect(transport.pages).toHaveLength(501)
    const snapshot = await loadConnectorPermissionSnapshot(connector.id)
    expect(snapshot?.metadata).toMatchObject({
      projects: expect.any(Array),
      projectPermissions: { rowCount: 150_000 },
    })
    const page = await search(ids.aliceId, '149999', undefined, 20, connector.id)
    const first = page.results[0]
    if (!first) throw new Error('Missing last-project result')
    expect((await read(ids.aliceId, first.documentId)).chunks.length).toBeGreaterThan(0)
    await expect(read(ids.bobId, first.documentId)).rejects.toMatchObject({ code: 'not_found' })
    const beforeBroadSearch = transport.paths.length
    const broad = await search(ids.aliceId, undefined, undefined, 20, connector.id)
    expect(broad.results.map((row) => decodeLiveReference(row.documentId).container)).toEqual([
      '149999',
    ])
    expect(
      transport.paths
        .slice(beforeBroadSearch)
        .filter((path) => /^\/api\/v4\/projects\/\d+\/search$/.test(path))
    ).toEqual([])
    const legacy = await search(ids.aliceId, undefined, '1:20:49999:0:1', 20, connector.id)
    expect(legacy.results.map((row) => decodeLiveReference(row.documentId).container)).toEqual([
      '149999',
    ])
    const source = { organizationId, sourceId: connector.id }
    const discover = async (importId?: string, expectedRevision = 1) => {
      const job = await startSourceDiscovery.execute({
        principal: actor,
        input: { ...source, expectedRevision, importId },
      })
      if (!job.discoveryId) throw new Error('Expected group discovery')
      return waitForDiscovery(job.discoveryId)
    }
    largeProjectCount = 50_001
    try {
      const moving = simulateLatency()
      const failed = await discover()
      moving.mockRestore()
      expect(failed).toMatchObject({
        status: 'failed',
        projects: 50000,
        error: expect.stringContaining('50,000'),
      })
      await expect(
        replaceSearchSourcePermissions.execute({
          principal: principal(ids.aliceId),
          input: {
            organizationId: ids.organizationId,
            sourceId: connector.id,
            expectedRevision: 1,
            discoveryId: failed.discoveryId,
            permissions: uploads,
          },
        })
      ).rejects.toMatchObject({ code: 'conflict' })
      expect(await loadConnectorPermissionSnapshot(connector.id)).toEqual(snapshot)
      expect(
        (await search(ids.aliceId, '149999', undefined, 20, connector.id)).results.length
      ).toBeGreaterThan(0)
    } finally {
      largeProjectCount = 50_000
    }
    const advancing = simulateLatency()
    transport.inconsistentPage = true
    const truncated = await discover()
    expect(truncated).toMatchObject({
      status: 'failed',
      projects: 5900,
      error: expect.stringContaining('page'),
    })
    transport.inconsistentPage = false
    const initial = await discover()
    const { id: importId } = await createSearchSourcePermissionImport.execute({
      principal: actor,
      input: {
        ...source,
        discoveryId: initial.discoveryId,
        manifest: {
          provider: 'gitlab',
          expectedRevision: 1,
          userMapping: { filename: 'users.csv', rowCount: 1, parts: 1 },
          projectPermissions: {
            filename: 'projects.csv',
            format: 'project-readers',
            rowCount: 1,
            parts: 1,
          },
        },
      },
    })
    const part = async (
      partNumber: number,
      field: 'userMapping' | 'projectPermissions',
      content: string
    ) =>
      putSearchSourcePermissionImportPart.execute({
        principal: actor,
        input: { ...source, importId, partNumber, field, content },
      })
    await part(0, 'userMapping', `2,${ids.bobId}@fixture.test`)
    await expect(discover(importId)).rejects.toMatchObject({ code: 'validation' })
    await part(
      1,
      'projectPermissions',
      'project_path,user_ids\nlarge/project-49999-permission-fixture,2 3'
    )
    const complete = (discoveryId?: string) =>
      completeSearchSourcePermissionImport.execute({
        principal: actor,
        input: { ...source, importId, discoveryId },
      })
    await expect(complete(initial.discoveryId)).rejects.toMatchObject({ code: 'conflict' })
    expect(await loadConnectorPermissionSnapshot(connector.id)).toEqual(snapshot)
    const hasGrant = (userId: string) =>
      hasConnectorPermissionGrant(connector.id, 'project:149999', `u:${userId}@fixture.test`)
    expect(await hasGrant(ids.aliceId)).toBe(true)
    expect(await hasGrant(ids.bobId)).toBe(false)
    const beforeFinal = transport.pages.length
    const final = await discover(importId)
    expect(final.status).toBe('ready')
    expect(await complete(final.discoveryId)).toEqual({ revision: 2 })
    advancing.mockRestore()
    expect(transport.pages.slice(beforeFinal)).toEqual(Array.from({ length: 501 }, (_, i) => i + 1))
    await expect(read(ids.aliceId, first.documentId)).rejects.toThrow(
      'This GitLab source is not available to your account.'
    )
    expect(
      await loadConnectorPermissionGroupTokens(`u:${ids.bobId}@fixture.test`, {
        kind: 'organization',
        organizationId,
      })
    ).toEqual([])
    const after = await search(ids.bobId, '149999', undefined, 20, connector.id)
    const granted = after.results[0]
    if (!granted) throw new Error('Missing grant for the new reader')
    expect(decodeLiveReference(granted.documentId).container).toBe('149999')
    expect((await read(ids.bobId, granted.documentId)).chunks.length).toBeGreaterThan(0)
    const inlineClock = simulateLatency()
    try {
      const inline = await discover(undefined, 2)
      expect(inline.status).toBe('ready')
      await expect(
        replaceSearchSourcePermissions.execute({
          principal: actor,
          input: {
            ...source,
            expectedRevision: 2,
            discoveryId: inline.discoveryId,
            permissions: {
              ...uploads,
              projectPermissions: {
                filename: 'permissions.csv',
                content: 'project_path,user_id\nlarge/project-49999-permission-fixture,1',
              },
            },
          },
        })
      ).resolves.toEqual({ revision: 3 })
    } finally {
      inlineClock.mockRestore()
    }
    expect(await hasGrant(ids.aliceId)).toBe(true)
    expect(await hasGrant(ids.bobId)).toBe(false)
    checks.push(
      `Checkpointed 50k group with 2.1–3.15s simulated pages, atomic import, failed-update rollback (${Math.round(performance.now() - started)} ms)`
    )
  }, 180_000)
})
