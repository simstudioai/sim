/** GitLab group Search: a complete 50,000-project group and its over-bound rediscovery. */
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

import { createKnowledgeConnector } from '@/lib/knowledge/application/connectors'
import { replaceSearchSourcePermissions } from '@/lib/knowledge/application/source-permissions'
import { loadConnectorPermissionSnapshot } from '@/lib/knowledge/connectors/permission-store'
import { decodeLiveReference } from '@/lib/sim-search/live/reference'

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
    const { connector } = await createKnowledgeConnector.execute({
      principal: principal(ids.aliceId),
      input: {
        knowledgeBaseId: ids.knowledgeBaseId,
        assertedOrganizationId: ids.organizationId,
        connectorType: 'gitlab',
        accessMode: 'admin',
        apiKey: token,
        sourceConfig: { ...config, group: '8' },
        permissionConfig: { ...uploads, mode: 'csv' },
        syncIntervalMinutes: 60,
      },
    })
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
    largeProjectCount = 50_001
    try {
      await expect(
        replaceSearchSourcePermissions.execute({
          principal: principal(ids.aliceId),
          input: {
            organizationId: ids.organizationId,
            sourceId: connector.id,
            expectedRevision: 1,
            permissions: uploads,
          },
        })
      ).rejects.toMatchObject({ code: 'validation' })
      expect(await loadConnectorPermissionSnapshot(connector.id)).toEqual(snapshot)
      expect(
        (await search(ids.aliceId, '149999', undefined, 20, connector.id)).results.length
      ).toBeGreaterThan(0)
    } finally {
      largeProjectCount = 50_000
    }
    checks.push(
      `Complete large-group discovery, larger CSV replacement and failed-update rollback (${Math.round(performance.now() - started)} ms)`
    )
  })
})
