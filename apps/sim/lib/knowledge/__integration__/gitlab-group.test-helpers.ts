/** Real authorization, PostgreSQL, encryption, revision locks and HTTP provider responses. */

import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  knowledgeBase,
  knowledgeConnector,
  member,
  organization,
  organizationSearchIntegration,
  permissionGroup,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createPersonalApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll } from 'vitest'
import { seedKnowledgeAclFixture } from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { createKnowledgeConnector } from '@/lib/knowledge/application/connectors'
import { createManagedSearchSource } from '@/lib/knowledge/application/manage-search-sources'
import { replaceSearchSourcePermissions } from '@/lib/knowledge/application/source-permissions'
import { readLiveDocument, searchLiveKnowledge } from '@/lib/sim-search/live/application'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/** Ids of the seeded organization, workspace, users, and knowledge base. */
export type GitlabGroupIds = Awaited<ReturnType<typeof seedKnowledgeAclFixture>>

/** The suite's mutable provider state: each piece backs it with its own `let` bindings. */
export interface GitlabGroupState {
  ids: GitlabGroupIds
  sourceId: string
  legacyId: string
  readonly moved: boolean
  readonly failedDiscovery: boolean
  readonly added: boolean
  readonly confidential: boolean
  readonly providerState: string
  readonly largeProjectCount: number
  /** The search backend that serves group code search, if the instance has one. */
  readonly groupCode: 'advanced' | 'exact' | undefined
  readonly nativeGroup: boolean
  readonly rejectOriginalToken: boolean
}

/**
 * Serves the GitLab API fixture from `state`, seeds the organization, a legacy project source
 * and the group Search source, and writes the checks to `reportPathEnv` (when set) on teardown.
 */
export function createGitlabGroupFixture(
  state: GitlabGroupState,
  transport: { origin: string },
  reportPathEnv: string
) {
  const atlasBlob = {
    project_id: 11,
    filename: 'atlas.md',
    path: 'atlas.md',
    ref: 'main',
    data: 'Atlas code content',
  }
  const checks: string[] = []
  const token = 'disposable-group-test-token'
  const rotatedToken = 'disposable-rotated-group-test-token'
  const principal = (userId: string): Principal =>
    createPersonalApiKeyPrincipal({ userId, keyId: 'group-test' })
  const config = {
    host: 'gitlab.fixture.test',
    scope: 'group',
    group: 'team',
    contentTypes: 'issues',
  }
  const permissions = (revoke = false, namespace = 'team') => ({
    provider: 'gitlab' as const,
    userMapping: {
      filename: 'users.csv',
      content: `user_id,email\n1,${state.ids.aliceId}@fixture.test\n2,${state.ids.bobId}@fixture.test`,
    },
    projectPermissions: {
      filename: 'permissions.csv',
      content: `project_path,user_id\n${namespace}/a,${revoke ? 2 : 1}\n${namespace}/b,2${state.added ? `\n${namespace}/c,1` : ''}`,
    },
  })
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture')
    const path = decodeURIComponent(url.pathname)
    const reply = (status: number, body: unknown, headers = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers })
      response.end(JSON.stringify(body))
    }
    const acceptedTokens = state.rejectOriginalToken ? [rotatedToken] : [token, rotatedToken]
    if (
      !acceptedTokens.some(
        (accepted) =>
          request.headers['private-token'] === accepted ||
          request.headers.authorization === `Bearer ${accepted}`
      )
    )
      return reply(401, {})
    if (state.providerState === 'revoked') return reply(401, {})
    const namespace = state.providerState === 'renamed' ? 'renamed-team' : 'team'
    if (path === '/api/v4/user') return reply(200, { id: 50, state: 'active', locked: false })
    if (path === '/api/v4/groups/8') return reply(200, { id: 8, full_path: 'large' })
    if (path === '/api/v4/groups/8/projects') {
      const page = Number(url.searchParams.get('page') ?? 1)
      const offset = (page - 1) * 100
      return reply(
        200,
        Array.from(
          { length: Math.max(0, Math.min(100, state.largeProjectCount - offset)) },
          (_, index) => ({
            id: 100_000 + offset + index,
            path_with_namespace: `large/project-${String(offset + index).padStart(5, '0')}-permission-fixture`,
          })
        )
      )
    }
    if (path === '/api/v4/projects/149999')
      return reply(200, {
        id: 149999,
        path_with_namespace: 'large/project-49999-permission-fixture',
        web_url: 'https://gitlab.fixture.test/large/project-49999-permission-fixture',
      })
    if (
      path === '/api/v4/groups/8/search' ||
      path === '/api/v4/projects/149999/search' ||
      path === '/api/v4/projects/149999/issues/1'
    ) {
      const issue = {
        project_id: 149999,
        iid: 1,
        title: 'Atlas last project',
        description: 'Atlas permitted content',
        confidential: false,
        state: 'opened',
        labels: [],
        web_url: 'https://gitlab.fixture.test/large/project-49999-permission-fixture/-/issues/1',
      }
      return reply(200, path.endsWith('/search') ? [issue] : issue)
    }
    if (path === '/api/v4/projects/149999/issues/1/notes') return reply(200, [])
    if (path === '/api/v4/groups/team' && state.providerState === 'renamed')
      return reply(301, {}, { location: '/api/v4/groups/7' })
    if (path === '/api/v4/groups/team' || path === '/api/v4/groups/7')
      return reply(200, { id: 7, full_path: namespace })
    if (path === '/api/v4/groups/7/search') {
      if (state.providerState === 'search-token-expired') return reply(401, {})
      if (state.providerState === 'search-rate-limited')
        return reply(429, {}, { 'retry-after': '60' })
      const scope = url.searchParams.get('scope')
      const excludeForks = url.searchParams.get('exclude_forks')
      // GitLab accepts `exclude_forks`, even `false`, only where exact code search serves the scope.
      if (excludeForks !== null && !(state.groupCode === 'exact' && scope === 'blobs'))
        return reply(400, { error: 'exclude_forks supported only with exact code search' })
      if (state.groupCode && scope === 'blobs')
        return reply(
          200,
          state.groupCode === 'exact' && excludeForks !== 'false' ? [] : [atlasBlob]
        )
      if (!state.nativeGroup || scope !== 'issues') return reply(400, {})
      if (url.searchParams.get('include_archived') !== 'true') return reply(200, [])
      const rows = [12, 11, 13, 99, 11].map((id, index) => ({
        project_id: id,
        iid: index === 4 ? 2 : 1,
        title: `Atlas ${id}`,
        description: 'Atlas content',
        confidential: index === 4,
        state: 'opened',
        labels: [],
        web_url: `https://gitlab.fixture.test/${namespace}/${id === 11 ? 'a' : id === 12 ? 'b' : 'c'}/-/issues/1`,
      }))
      const page = Number(url.searchParams.get('page') ?? 1)
      const size = Number(url.searchParams.get('per_page') ?? 20)
      if (page === 5000) return reply(200, [rows[1], rows[2]])
      return reply(200, rows.slice((page - 1) * size, page * size))
    }
    if (path === '/api/v4/groups/7/projects') {
      if (url.searchParams.get('with_shared') !== 'false') return reply(400, {})
      const projects = [
        { id: 11, path_with_namespace: `${namespace}/a` },
        { id: 12, path_with_namespace: `${namespace}/b` },
      ]
      if (state.added) projects.push({ id: 13, path_with_namespace: `${namespace}/c` })
      const page = url.searchParams.get('page') ?? '1'
      if (page === '1')
        return reply(200, projects.slice(0, 1), {
          'x-total': String(projects.length),
          'x-next-page': '2',
        })
      if (state.failedDiscovery) return reply(403, {})
      return reply(200, projects.slice(1), {
        'x-total': String(projects.length),
        'x-next-page': '',
      })
    }
    if (path === '/api/v4/projects/team/a')
      return reply(200, {
        id: 11,
        path_with_namespace: 'team/a',
        default_branch: 'main',
        web_url: 'https://gitlab.fixture.test/team/a',
      })
    const match = path.match(/^\/api\/v4\/projects\/(11|12|13)(.*)$/)
    if (!match) return reply(404, {})
    const id = Number(match[1])
    const projectPath =
      id === 11
        ? state.moved
          ? 'outside/a'
          : `${namespace}/a`
        : id === 12
          ? `${namespace}/b`
          : `${namespace}/c`
    const issue = (iid: number) => ({
      project_id: id,
      iid,
      title: `Atlas ${id} ${iid}`,
      description: `Atlas content ${id} ${iid}`,
      confidential: state.confidential,
      state: 'opened',
      labels: [],
      web_url: `https://gitlab.fixture.test/${projectPath}/-/issues/${iid}`,
    })
    if (!match[2])
      return reply(200, {
        id,
        path_with_namespace: projectPath,
        web_url: `https://gitlab.fixture.test/${projectPath}`,
      })
    if (match[2] === '/search') {
      if (state.providerState === 'search-token-expired') return reply(401, {})
      if (state.providerState === 'search-rate-limited')
        return reply(429, {}, { 'retry-after': '60' })
      if (url.searchParams.get('scope') === 'blobs' && id === 11 && state.nativeGroup)
        return reply(200, [atlasBlob])
      if (url.searchParams.get('scope') !== 'issues') return reply(200, [])
      const page = Number(url.searchParams.get('page') ?? 1)
      const size = Number(url.searchParams.get('per_page') ?? 20)
      return reply(200, [issue(1), issue(2), issue(3)].slice((page - 1) * size, page * size))
    }
    const issueMatch = match[2]?.match(/^\/issues\/(\d+)$/)
    if (issueMatch) return reply(200, issue(Number(issueMatch[1])))
    if (match[2] === '/repository/files/atlas.md')
      return reply(200, {
        file_name: 'atlas.md',
        content: Buffer.from('Atlas code content').toString('base64'),
      })
    if (match[2]?.endsWith('/notes')) return reply(200, [])
    return reply(404, {})
  })

  const search = (
    userId: string,
    project?: string,
    cursor?: string,
    topK = 20,
    accountId = state.sourceId,
    kind: 'issues' | 'all' = 'issues'
  ) =>
    searchLiveKnowledge.execute({
      principal: principal(userId),
      input: {
        organizationId: state.ids.organizationId,
        query: 'Atlas',
        topK,
        filters: { source: 'gitlab' },
        nativeQueries: [
          {
            provider: 'gitlab',
            query: 'Atlas',
            ...(kind === 'issues' ? { kind: 'issues' as const } : {}),
            accountId: `gitlab-source:${accountId}`,
            ...(project ? { project } : {}),
            ...(cursor ? { cursor } : {}),
          },
        ],
        resultSecretRegistry: new ResolvedSecretTraceRegistry(),
      },
    })
  const read = (userId: string, documentId: string) =>
    readLiveDocument.execute({
      principal: principal(userId),
      input: {
        organizationId: state.ids.organizationId,
        documentId,
        limit: 3,
        resultSecretRegistry: new ResolvedSecretTraceRegistry(),
      },
    })
  const replace = (revision: number, revoke = false) =>
    replaceSearchSourcePermissions.execute({
      principal: principal(state.ids.aliceId),
      input: {
        organizationId: state.ids.organizationId,
        sourceId: state.sourceId,
        expectedRevision: revision,
        permissions: permissions(revoke),
      },
    })

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing fixture address')
    transport.origin = `http://127.0.0.1:${address.port}`
    state.ids = await seedKnowledgeAclFixture()
    await db.delete(knowledgeConnector).where(eq(knowledgeConnector.id, state.ids.connectorId))
    await db
      .update(knowledgeBase)
      .set({ workspaceId: null, organizationId: state.ids.organizationId, isSearchIndex: true })
      .where(eq(knowledgeBase.id, state.ids.knowledgeBaseId))
    await db.insert(member).values(
      [state.ids.aliceId, state.ids.bobId].map((id) => ({
        id: generateId(),
        organizationId: state.ids.organizationId,
        userId: id,
        role: id === state.ids.aliceId ? 'owner' : 'member',
        createdAt: new Date(),
      }))
    )
    await db.insert(permissionGroup).values({
      id: generateId(),
      organizationId: state.ids.organizationId,
      name: 'Search API',
      createdBy: state.ids.aliceId,
      isDefault: true,
      config: { allowSearchApi: true },
    })
    await db
      .insert(organizationSearchIntegration)
      .values({ organizationId: state.ids.organizationId, connectorType: 'gitlab', approved: true })
    const create = (sourceConfig: Record<string, unknown>) =>
      createKnowledgeConnector.execute({
        principal: principal(state.ids.aliceId),
        input: {
          knowledgeBaseId: state.ids.knowledgeBaseId,
          assertedOrganizationId: state.ids.organizationId,
          connectorType: 'gitlab',
          accessMode: 'admin',
          apiKey: token,
          sourceConfig,
          permissionConfig: { ...permissions(), mode: 'csv' },
          syncIntervalMinutes: 60,
        },
      })
    state.legacyId = (
      await create({ host: config.host, project: '11', contentTypes: 'issues' })
    ).connector.id
    state.sourceId = (
      await createManagedSearchSource.execute({
        principal: principal(state.ids.aliceId),
        input: {
          organizationId: state.ids.organizationId,
          connectorType: 'gitlab',
          accessMode: 'admin',
          apiKey: token,
          sourceConfig: config,
          permissionConfig: { ...permissions(), mode: 'csv' },
        },
      })
    ).connector.id
  }, 60000)

  afterAll(async () => {
    const reportPath = process.env[reportPathEnv]
    if (reportPath)
      await writeFile(
        reportPath,
        JSON.stringify(
          {
            boundary:
              'Application use cases, real PostgreSQL and HTTP GitLab API fixture; TLS/SSRF transport substituted',
            checks,
          },
          null,
          2
        )
      )
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (state.ids) {
      await deleteWorkspaceFixture(db, eq(workspace.id, state.ids.workspaceId))
      await db.delete(organization).where(eq(organization.id, state.ids.organizationId))
      await db.delete(user).where(inArray(user.id, [state.ids.aliceId, state.ids.bobId]))
    }
    await db.$client.end()
  })

  return { checks, token, rotatedToken, principal, config, permissions, search, read, replace }
}
