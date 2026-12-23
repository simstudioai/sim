/** Real PostgreSQL coverage for staged CSV integrity and active-generation authorization. */
import { db } from '@sim/db'
import {
  knowledgeConnector,
  knowledgeConnectorPermissionImport as imports,
  knowledgeConnectorPermissionImportGrant as grants,
  knowledgeConnectorPermissionImportIdentity as identities,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PermissionImportManifest } from '@/lib/api/contracts/v2/source-permission-imports'
import type { DbTransaction } from '@/lib/db/types'
import { seedKnowledgeAclFixture } from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { loadConnectorPermissionGroupTokens } from '@/lib/knowledge/access/connector-permissions'
import {
  appendPermissionImportPart,
  loadPermissionImport,
  permissionImportSummaries,
  validatePermissionImportScope,
} from '@/lib/knowledge/connectors/permission-import-store'
import {
  connectorsGrantingSubject,
  countConnectorMetadataItems,
  countGrantedCollections,
  hasConnectorPermissionGrant,
  readConnectorPermissionGrants,
  writeConnectorPermissions,
} from '@/lib/knowledge/connectors/permission-store'
import { connectorPermissionGroupToken } from '@/lib/knowledge/connectors/permission-tokens'
import {
  gitLabPermissionData,
  loadGitLabPermissionSnapshot,
  prepareGitLabPermissions,
  readGitLabPermissionSummaries,
} from '@/connectors/gitlab/permission-config/repository'

describe('permission import persistence and access', () => {
  const owners: Awaited<ReturnType<typeof seedKnowledgeAclFixture>>[] = []
  const metadata = {
    host: 'https://gitlab.example.com',
    group: { id: 1, path: 'engineering', includeSubgroups: true },
    projects: [
      { id: 11, path: 'engineering/allowed' },
      { id: 12, path: 'engineering/other' },
    ],
    mode: 'csv' as const,
    userMapping: { filename: 'users.csv', uploadedAt: new Date(0).toISOString(), rowCount: 1 },
    projectPermissions: {
      filename: 'permissions.csv',
      uploadedAt: new Date(0).toISOString(),
      rowCount: 1,
    },
  }

  beforeAll(async () => {
    owners.push(await seedKnowledgeAclFixture())
    owners.push(await seedKnowledgeAclFixture())
  })
  afterAll(async () => {
    for (const owner of owners) {
      await deleteWorkspaceFixture(db, eq(workspace.id, owner.workspaceId))
      await db.delete(organization).where(eq(organization.id, owner.organizationId))
      await db.delete(user).where(inArray(user.id, [owner.aliceId, owner.bobId]))
    }
    await db.$client.end()
  })

  async function source(owner = owners[0]) {
    const id = generateId()
    await db.insert(knowledgeConnector).values({
      id,
      knowledgeBaseId: owner.knowledgeBaseId,
      connectorType: 'gitlab',
      sourceConfig: { scope: 'group', host: metadata.host, group: '1', includeSubgroups: 'true' },
      accessMode: 'admin',
    })
    return id
  }

  async function locked<T>(connectorId: string, run: (tx: DbTransaction) => Promise<T>) {
    return db.transaction(async (tx) => {
      await tx
        .select({ id: knowledgeConnector.id })
        .from(knowledgeConnector)
        .where(eq(knowledgeConnector.id, connectorId))
        .for('update')
      return run(tx)
    })
  }

  async function createImport(
    connectorId: string,
    expectedRevision: number,
    options: Partial<Pick<PermissionImportManifest, 'userMapping' | 'projectPermissions'>> = {},
    catalog = metadata.projects
  ) {
    const id = generateId()
    await db.insert(imports).values({
      id,
      connectorId,
      credentialBinding: 'key:fixture:fixture',
      expectedRevision,
      metadata: { ...metadata, projects: catalog },
      manifest: {
        provider: 'gitlab',
        expectedRevision,
        userMapping: { filename: 'users.csv', parts: 1, rowCount: 1 },
        projectPermissions: { filename: 'permissions.csv', parts: 1, rowCount: 1 },
        ...options,
      },
      expiresAt: new Date(Date.now() + 600_000),
    })
    return id
  }

  async function append(
    connectorId: string,
    importId: string,
    part: Parameters<typeof appendPermissionImportPart>[2]
  ) {
    return locked(connectorId, async (tx) => {
      const [record] = await tx
        .select()
        .from(imports)
        .where(and(eq(imports.id, importId), eq(imports.connectorId, connectorId)))
        .for('update')
      if (!record) throw new Error('Import fixture is missing')
      return appendPermissionImportPart(tx, record, part)
    })
  }

  async function publish(
    connectorId: string,
    importId: string,
    expectedRevision: number,
    projects = metadata.projects
  ) {
    return locked(connectorId, async (tx) => {
      const revision = await writeConnectorPermissions(tx, connectorId, {
        expectedRevision,
        metadata: { ...metadata, projects },
        payload: { importId },
        groups: [],
      })
      await tx.update(imports).set({ completedRevision: revision }).where(eq(imports.id, importId))
      return revision
    })
  }

  it('keeps compact reader lists private until activation and rejects ambiguous or out-of-scope grants', async () => {
    const connectorId = await source()
    const alice = 'u:alice@fixture.test'
    const bob = 'u:bob@fixture.test'
    await locked(connectorId, (tx) =>
      writeConnectorPermissions(tx, connectorId, {
        expectedRevision: 0,
        metadata,
        payload: {},
        groups: [{ groupKey: 'project:12', subjects: [alice] }],
      })
    )
    const id = await createImport(connectorId, 1, {
      userMapping: { filename: 'users.csv', parts: 1, rowCount: 2 },
      projectPermissions: {
        filename: 'projects.csv',
        format: 'project-readers',
        parts: 2,
        rowCount: 2,
      },
    })
    await append(connectorId, id, {
      partNumber: 0,
      field: 'userMapping',
      content: '1,alice@fixture.test\n11,bob@fixture.test\n',
    })
    const part = (number: number, content: string) =>
      append(connectorId, id, {
        partNumber: number,
        field: 'projectPermissions',
        content,
      })
    const header = 'project_path,user_ids\n'
    for (const invalid of [
      'project_path,user_id\nengineering/allowed,1',
      'engineering/allowed,1',
      `${header}engineering/allowed,1 0`,
      `${header}engineering/allowed,1 01`,
      `${header}outside/project,1`,
      `${header}engineering/allowed,1 1`,
      `${header}engineering/allowed,${Array.from({ length: 50_001 }, (_, index) => index + 1).join(' ')}`,
    ]) {
      await expect(part(1, invalid)).rejects.toMatchObject({ code: 'validation' })
    }
    const first = `${header}engineering/allowed,1 11 42\n`
    await part(1, first)
    expect(await part(1, first)).toEqual({ nextPart: 2 })
    await expect(part(2, first)).rejects.toMatchObject({ code: 'validation' })
    await part(2, `${header}engineering/other,11\n`)
    expect(await hasConnectorPermissionGrant(connectorId, 'project:12', alice)).toBe(true)
    expect(await hasConnectorPermissionGrant(connectorId, 'project:11', bob)).toBe(false)
    const record = await loadPermissionImport(id, connectorId)
    if (!record) throw new Error('Missing import')
    expect(record.readerCount).toBe(4)
    await expect(
      validatePermissionImportScope(record, {
        ...metadata,
        projects: [{ id: 99, path: 'engineering/allowed' }, metadata.projects[1]],
      })
    ).rejects.toMatchObject({ code: 'validation' })
    await validatePermissionImportScope(record, metadata)
    expect((await permissionImportSummaries(record)).projectPermissions.rowCount).toBe(2)
    const revision = await publish(connectorId, id, 1)
    const keys = ['project:11', 'project:12']
    expect(await readConnectorPermissionGrants(connectorId, revision, keys, alice)).toEqual(
      new Set(['project:11'])
    )
    expect(await readConnectorPermissionGrants(connectorId, revision, keys, bob)).toEqual(
      new Set(keys)
    )
    expect(
      await loadConnectorPermissionGroupTokens(alice, {
        kind: 'workspace',
        workspaceId: owners[0].workspaceId,
      })
    ).toEqual([connectorPermissionGroupToken(connectorId, 'project:11')])
    expect(
      await loadConnectorPermissionGroupTokens(alice, {
        kind: 'workspace',
        workspaceId: owners[1].workspaceId,
      })
    ).toEqual([])
    expect(await connectorsGrantingSubject([connectorId], 'u:unknown@fixture.test')).toEqual(
      new Set()
    )
    expect(await readConnectorPermissionGrants(connectorId, 1, keys, bob)).toEqual(new Set())
    await locked(connectorId, (tx) =>
      writeConnectorPermissions(tx, connectorId, {
        expectedRevision: revision,
        metadata,
        payload: {},
        groups: [],
      })
    )
    expect(await hasConnectorPermissionGrant(connectorId, 'project:11', bob)).toBe(false)
  })

  it('limits the total compact memberships across parts without committing the rejected receipt', async () => {
    const connectorId = await source()
    const id = await createImport(connectorId, 1, {
      projectPermissions: {
        filename: 'projects.csv',
        format: 'project-readers',
        parts: 1,
        rowCount: 1,
      },
    })
    await append(connectorId, id, {
      partNumber: 0,
      field: 'userMapping',
      content: '1,alice@fixture.test\n',
    })
    await db.update(imports).set({ readerCount: 49_999_999 }).where(eq(imports.id, id))
    const part = {
      partNumber: 1,
      field: 'projectPermissions' as const,
      content: 'project_path,user_ids\nengineering/allowed,1 2\n',
    }
    await expect(append(connectorId, id, part)).rejects.toMatchObject({ code: 'validation' })
    await append(connectorId, id, {
      ...part,
      content: 'project_path,user_ids\nengineering/allowed,1\n',
    })
    expect((await loadPermissionImport(id, connectorId))?.readerCount).toBe(50_000_000)
  })

  // Exercise dense snapshots on manual CI runs without adding that load to every PR.
  it.each(
    process.env.GITHUB_EVENT_NAME === 'workflow_dispatch'
      ? [
          [4500, 4000],
          [15000, 2700],
        ]
      : [[120, 1000]]
  )(
    'imports %i projects with %i readers per project in bounded parts',
    async (projectCount, readers) => {
      const connectorId = await source()
      const projects = Array.from({ length: projectCount }, (_, i) => ({
        id: i + 1,
        path: `engineering/repo-${i}`,
      }))
      await locked(connectorId, (tx) =>
        writeConnectorPermissions(tx, connectorId, {
          expectedRevision: 0,
          metadata: { ...metadata, projects },
          payload: {},
          groups: [],
        })
      )
      const rowsPerPart = 40
      const id = await createImport(
        connectorId,
        1,
        {
          userMapping: { filename: 'users.csv', parts: 1, rowCount: readers + 1 },
          projectPermissions: {
            filename: 'projects.csv',
            format: 'project-readers',
            parts: Math.ceil(projectCount / rowsPerPart),
            rowCount: projectCount,
          },
        },
        projects
      )
      const ids = Array.from({ length: readers }, (_, i) => i + 1)
      await append(connectorId, id, {
        partNumber: 0,
        field: 'userMapping',
        content: [...ids, readers + 1].map((n) => `${n},reader${n}@fixture.test\n`).join(''),
      })
      const shared = ids.slice(1).join(' ')
      for (let i = 0; i < projectCount; i += rowsPerPart) {
        const content = `project_path,user_ids\n${projects
          .slice(i, i + rowsPerPart)
          .map((p) => `${p.path},${p.id % 2 === 0 ? 1 : readers + 1} ${shared}\n`)
          .join('')}`
        await append(connectorId, id, {
          partNumber: i / rowsPerPart + 1,
          field: 'projectPermissions',
          content,
        })
      }
      const record = await loadPermissionImport(id, connectorId)
      if (!record) throw new Error('Missing import')
      expect(record.readerCount).toBe(projectCount * readers)
      await validatePermissionImportScope(record, { ...metadata, projects })
      const revision = await publish(connectorId, id, 1, projects)
      const allowed = await readConnectorPermissionGrants(
        connectorId,
        revision,
        projects.map((p) => `project:${p.id}`),
        'u:reader1@fixture.test'
      )
      expect(allowed).toEqual(
        new Set(projects.filter((p) => p.id % 2 === 0).map((p) => `project:${p.id}`))
      )
    },
    300_000
  )

  it('creates a CSV source without files that grants nobody until its first import publishes', async () => {
    const connectorId = await source()
    const alice = `u:${owners[0].aliceId}@fixture.test`
    const scope = { host: metadata.host, group: metadata.group, projects: metadata.projects }
    const created = prepareGitLabPermissions({ mode: 'csv' }, scope, null, false)
    await locked(connectorId, (tx) =>
      writeConnectorPermissions(tx, connectorId, {
        ...gitLabPermissionData(created),
        expectedRevision: created.expectedRevision,
      })
    )
    expect((await readGitLabPermissionSummaries([connectorId])).get(connectorId)).toEqual({
      mode: 'csv',
      revision: 1,
      userMapping: null,
      projectPermissions: null,
    })
    const stored = await loadGitLabPermissionSnapshot(connectorId)
    expect(stored).toMatchObject({ mode: 'csv', userMappingRows: null, revision: 1 })
    expect(await connectorsGrantingSubject([connectorId], alice)).toEqual(new Set())
    expect(
      await loadConnectorPermissionGroupTokens(alice, {
        kind: 'workspace',
        workspaceId: owners[0].workspaceId,
      })
    ).toEqual([])

    const id = await createImport(connectorId, 1)
    /** Import creation records the source's current metadata, which has no file summaries yet. */
    await db
      .update(imports)
      .set({ metadata: gitLabPermissionData(created).metadata })
      .where(eq(imports.id, id))
    await append(connectorId, id, {
      partNumber: 0,
      field: 'userMapping',
      content: `1,${owners[0].aliceId}@fixture.test\n`,
    })
    await append(connectorId, id, {
      partNumber: 1,
      field: 'projectPermissions',
      content: 'engineering/allowed,1\n',
    })
    const record = await loadPermissionImport(id, connectorId)
    if (!record || !stored) throw new Error('Missing import or source permissions')
    await validatePermissionImportScope(record, stored)
    const revision = await publish(connectorId, id, 1)
    expect(
      await readConnectorPermissionGrants(
        connectorId,
        revision,
        ['project:11', 'project:12'],
        alice
      )
    ).toEqual(new Set(['project:11']))
    expect((await loadGitLabPermissionSnapshot(connectorId))?.importId).toBe(id)
  })

  it('authorizes only the current completed generation while preserving owner, revision and rewrite gates', async () => {
    const connectorId = await source()
    const otherConnectorId = await source(owners[1])
    const alice = `u:${owners[0].aliceId}@fixture.test`
    const bobEmail = `${owners[0].bobId}@fixture.test`
    const bob = `u:${bobEmail}`
    await locked(connectorId, (tx) =>
      writeConnectorPermissions(tx, connectorId, {
        expectedRevision: 0,
        metadata,
        payload: {},
        groups: [{ groupKey: 'project:11', subjects: [alice] }],
      })
    )
    const pending = await createImport(connectorId, 1, {
      projectPermissions: { filename: 'permissions.csv', parts: 1, rowCount: 2 },
    })
    await append(connectorId, pending, {
      partNumber: 0,
      field: 'userMapping',
      content: `1,${bobEmail}\n`,
    })
    await append(connectorId, pending, {
      partNumber: 1,
      field: 'projectPermissions',
      content: 'engineering/allowed,1\nengineering/other,999\n',
    })
    expect(await hasConnectorPermissionGrant(connectorId, 'project:11', alice)).toBe(true)
    expect(await hasConnectorPermissionGrant(connectorId, 'project:11', bob)).toBe(false)

    const revision = await publish(connectorId, pending, 1)
    expect(await hasConnectorPermissionGrant(connectorId, 'project:11', alice)).toBe(false)
    expect(await hasConnectorPermissionGrant(connectorId, 'project:11', bob)).toBe(true)
    expect(await hasConnectorPermissionGrant(connectorId, 'project:12', bob)).toBe(false)
    expect(
      await readConnectorPermissionGrants(connectorId, revision - 1, ['project:11'], bob)
    ).toEqual(new Set())
    expect(
      await readConnectorPermissionGrants(connectorId, revision, ['project:11', 'project:12'], bob)
    ).toEqual(new Set(['project:11']))
    expect(await connectorsGrantingSubject([connectorId, otherConnectorId], bob)).toEqual(
      new Set([connectorId])
    )
    expect(
      await loadConnectorPermissionGroupTokens(bob, {
        kind: 'workspace',
        workspaceId: owners[0].workspaceId,
      })
    ).toEqual([connectorPermissionGroupToken(connectorId, 'project:11')])
    expect(
      await loadConnectorPermissionGroupTokens(bob, {
        kind: 'workspace',
        workspaceId: owners[1].workspaceId,
      })
    ).toEqual([])

    await db
      .update(knowledgeConnector)
      .set({ accessRewritePending: true })
      .where(eq(knowledgeConnector.id, connectorId))
    expect(
      await loadConnectorPermissionGroupTokens(bob, {
        kind: 'workspace',
        workspaceId: owners[0].workspaceId,
      })
    ).toEqual([])
    await db
      .update(knowledgeConnector)
      .set({ accessRewritePending: false })
      .where(eq(knowledgeConnector.id, connectorId))

    const replacement = await createImport(connectorId, revision)
    await append(connectorId, replacement, {
      partNumber: 0,
      field: 'userMapping',
      content: `1,${owners[0].aliceId}@fixture.test\n`,
    })
    await append(connectorId, replacement, {
      partNumber: 1,
      field: 'projectPermissions',
      content: 'engineering/other,1\n',
    })
    await publish(connectorId, replacement, revision)
    expect(await hasConnectorPermissionGrant(connectorId, 'project:11', bob)).toBe(false)
    expect(await hasConnectorPermissionGrant(connectorId, 'project:12', alice)).toBe(true)

    await locked(connectorId, (tx) =>
      writeConnectorPermissions(tx, connectorId, {
        expectedRevision: revision + 1,
        metadata,
        payload: {},
        groups: [{ groupKey: 'project:11', subjects: [bob] }],
      })
    )
    expect(await hasConnectorPermissionGrant(connectorId, 'project:12', alice)).toBe(false)
    expect(await hasConnectorPermissionGrant(connectorId, 'project:11', bob)).toBe(true)
  })

  it('counts the distinct active projects sources grant a reader together, and each source’s imported projects', async () => {
    const alice = 'u:alice@fixture.test'
    const bob = 'u:bob@fixture.test'
    const ids: string[] = []
    for (let index = 0; index < 6; index++) ids.push(await source())
    const [direct, published, unlisted, object, scalar, unsaved] = ids
    const save = (
      connectorId: string,
      input: Partial<Parameters<typeof writeConnectorPermissions>[2]>
    ) =>
      locked(connectorId, (tx) =>
        writeConnectorPermissions(tx, connectorId, {
          expectedRevision: 0,
          metadata,
          payload: {},
          groups: [],
          ...input,
        })
      )
    await save(direct, {
      groups: [
        { groupKey: 'project:11', subjects: [alice, bob] },
        { groupKey: 'project:12', subjects: [alice] },
      ],
    })
    await save(published, {
      groups: [
        { groupKey: 'project:11', subjects: [alice] },
        { groupKey: 'project:12', subjects: [alice] },
      ],
    })
    await save(unlisted, { metadata: { ...metadata, projects: undefined } })
    await save(object, { metadata: { ...metadata, projects: { id: 11 } } })
    await save(scalar, { metadata: { ...metadata, projects: 'engineering/allowed' } })

    const importId = await createImport(published, 1)
    await append(published, importId, {
      partNumber: 0,
      field: 'userMapping',
      content: '1,alice@fixture.test\n',
    })
    await append(published, importId, {
      partNumber: 1,
      field: 'projectPermissions',
      content: 'engineering/allowed,1\n',
    })
    expect(await countGrantedCollections([published], alice)).toBe(2)
    await publish(published, importId, 1, [metadata.projects[0]])
    /** The same project granted under a second path must still count once. */
    await db
      .insert(grants)
      .values({ importId, projectPath: 'engineering/renamed', userId: '1', groupKey: 'project:11' })

    expect(await countGrantedCollections([published], alice)).toBe(1)
    /** Project 11, granted to alice by both sources, counts once across them. */
    expect(await countGrantedCollections([direct, published], alice)).toBe(2)
    expect(await countGrantedCollections(ids, bob)).toBe(1)
    expect(await countConnectorMetadataItems(ids, 'projects')).toEqual(
      new Map([
        [direct, 2],
        [published, 1],
        [unlisted, 0],
        [object, 0],
        [scalar, 0],
      ])
    )
    expect((await countConnectorMetadataItems([unsaved], 'projects')).size).toBe(0)
  })

  it('preserves large permissions on settings saves and rejects partial or identity-changing replacements', async () => {
    const connectorId = await source()
    await locked(connectorId, (tx) =>
      writeConnectorPermissions(tx, connectorId, {
        expectedRevision: 0,
        metadata,
        payload: {},
        groups: [],
      })
    )
    const imported = await createImport(connectorId, 1)
    await append(connectorId, imported, {
      partNumber: 0,
      field: 'userMapping',
      content: '1,alice@fixture.test\n',
    })
    await append(connectorId, imported, {
      partNumber: 1,
      field: 'projectPermissions',
      content: 'engineering/allowed,1\n',
    })
    await publish(connectorId, imported, 1)
    const saved = await loadGitLabPermissionSnapshot(connectorId)
    expect(saved?.importId).toBe(imported)
    expect(saved?.userMappingRows).toBeNull()
    const prepared = prepareGitLabPermissions(
      { mode: 'csv', expectedRevision: 2 },
      metadata,
      saved,
      true
    )
    await locked(connectorId, (tx) =>
      writeConnectorPermissions(tx, connectorId, {
        ...gitLabPermissionData(prepared),
        expectedRevision: prepared.expectedRevision,
      })
    )
    expect(
      await readConnectorPermissionGrants(connectorId, 3, ['project:11'], 'u:alice@fixture.test')
    ).toEqual(new Set(['project:11']))
    expect(() =>
      prepareGitLabPermissions(
        {
          mode: 'csv',
          expectedRevision: 2,
          userMapping: { filename: 'users.csv', content: '1,bob@fixture.test\n' },
        },
        metadata,
        saved,
        true
      )
    ).toThrow('Replace both CSVs together')
    expect(() =>
      prepareGitLabPermissions(
        { mode: 'csv', expectedRevision: 2 },
        {
          ...metadata,
          projects: [{ id: 99, path: 'engineering/allowed' }],
        },
        saved,
        true
      )
    ).toThrow('A GitLab project identity changed')
    expect(
      await hasConnectorPermissionGrant(connectorId, 'project:11', 'u:alice@fixture.test')
    ).toBe(true)
  })

  it('rejects cross-part identity collisions and out-of-group rows without advancing the receipt', async () => {
    const connectorId = await source()
    const importId = await createImport(connectorId, 1, {
      userMapping: { filename: 'users.csv', parts: 2, rowCount: 3 },
      projectPermissions: { filename: 'permissions.csv', parts: 1, rowCount: 2 },
    })
    await append(connectorId, importId, {
      partNumber: 0,
      field: 'userMapping',
      content: '1,alice@fixture.test\n',
    })
    for (const content of [
      '2,alice@fixture.test\n3,carol@fixture.test\n',
      '1,bob@fixture.test\n3,carol@fixture.test\n',
    ]) {
      await expect(
        append(connectorId, importId, { partNumber: 1, field: 'userMapping', content })
      ).rejects.toMatchObject({ code: 'validation' })
    }
    expect(
      await db
        .select({ userId: identities.userId })
        .from(identities)
        .where(eq(identities.importId, importId))
    ).toEqual([{ userId: '1' }])
    expect(await loadPermissionImport(importId, connectorId)).toMatchObject({
      userRows: 1,
      projectRows: 0,
      partDigests: [expect.any(String)],
    })
    await append(connectorId, importId, {
      partNumber: 1,
      field: 'userMapping',
      content: '1,alice@fixture.test\n2,bob@fixture.test\n',
    })
    await expect(
      append(connectorId, importId, {
        partNumber: 2,
        field: 'projectPermissions',
        content: 'engineering/allowed,1\nelsewhere/private,2\n',
      })
    ).rejects.toMatchObject({ code: 'validation' })
    expect(
      await db.select({ userId: grants.userId }).from(grants).where(eq(grants.importId, importId))
    ).toEqual([])
    expect(await loadPermissionImport(importId, connectorId)).toMatchObject({
      userRows: 3,
      projectRows: 0,
      partDigests: [expect.any(String), expect.any(String)],
    })
    await append(connectorId, importId, {
      partNumber: 2,
      field: 'projectPermissions',
      content: 'engineering/allowed,1\nengineering/allowed,999\n',
    })
    const record = await loadPermissionImport(importId, connectorId)
    if (!record) throw new Error('Import fixture is missing')
    expect(await permissionImportSummaries(record)).toMatchObject({
      userMapping: { rowCount: 2 },
      projectPermissions: { rowCount: 2 },
    })
    expect(record.userRows).toBe(3)
  })

  it('rolls back a part and its receipt together when the enclosing transaction fails', async () => {
    const connectorId = await source()
    const importId = await createImport(connectorId, 1)
    const part = { partNumber: 0, field: 'userMapping' as const, content: '1,alice@fixture.test\n' }
    await expect(
      locked(connectorId, async (tx) => {
        const [record] = await tx
          .select()
          .from(imports)
          .where(eq(imports.id, importId))
          .for('update')
        if (!record) throw new Error('Import fixture is missing')
        await appendPermissionImportPart(tx, record, part)
        throw new Error('Fixture transaction failure after staging')
      })
    ).rejects.toThrow('Fixture transaction failure after staging')
    expect(
      await db
        .select({ userId: identities.userId })
        .from(identities)
        .where(eq(identities.importId, importId))
    ).toEqual([])
    expect(await loadPermissionImport(importId, connectorId)).toMatchObject({
      partDigests: [],
      userRows: 0,
      projectRows: 0,
      bytes: 0,
    })
    await expect(append(connectorId, importId, part)).resolves.toEqual({ nextPart: 1 })
  })

  it('revalidates canonical group and project identities before activating saved grants', async () => {
    const connectorId = await source()
    const importId = await createImport(connectorId, 1)
    await append(connectorId, importId, {
      partNumber: 0,
      field: 'userMapping',
      content: '1,alice@fixture.test\n',
    })
    await append(connectorId, importId, {
      partNumber: 1,
      field: 'projectPermissions',
      content: 'engineering/allowed,1\n',
    })
    const record = await loadPermissionImport(importId, connectorId)
    if (!record) throw new Error('Import fixture is missing')
    for (const scope of [
      { ...metadata, host: 'https://other.example.com' },
      { ...metadata, group: { ...metadata.group, id: 2 } },
      { ...metadata, projects: [{ id: 12, path: 'engineering/other' }] },
      { ...metadata, projects: [{ id: 99, path: 'engineering/allowed' }] },
    ]) {
      await expect(validatePermissionImportScope(record, scope)).rejects.toMatchObject({
        code: 'validation',
      })
    }
    await expect(
      validatePermissionImportScope(record, {
        ...metadata,
        projects: [...metadata.projects, { id: 13, path: 'engineering/new' }],
      })
    ).resolves.toBeUndefined()
  })
})
