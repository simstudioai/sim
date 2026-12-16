import {
  check,
  file,
  registerPublicShareSchema,
  sql,
  waitForDatabaseLock,
} from '@sim/db/public-share-ownership.test-helpers'
import { createDeferred } from '@sim/testing/helpers/deferred'
import type { Sql, TransactionSql } from 'postgres'
import { describe, expect } from 'vitest'

describe('Public share canonical ownership in PostgreSQL', () => {
  registerPublicShareSchema('PUBLIC_SHARE_OWNERSHIP_CONSTRAINTS_REPORT_PATH')

  function share(
    executor: Sql | TransactionSql,
    id = 'share',
    fileId = 'file',
    owner = 'project-a',
    kind: 'project' | 'workspace' = 'project'
  ) {
    return executor`INSERT INTO public_share (id, resource_type, resource_id, workspace_id, created_by, token, entity_type, entity_id)
      VALUES (${id}, 'file', ${fileId}, ${kind === 'workspace' ? owner : null}, 'user-a', ${id}, ${kind}, ${owner})`
  }

  for (const relationship of ['share', 'version'] as const) {
    check(
      `${relationship} creation preserves a legacy revision's exact timestamp and tracked provenance`,
      async () => {
        await sql`ALTER TABLE workspace_files DISABLE TRIGGER workspace_files_content_version_millisecond`
        try {
          await sql`INSERT INTO workspace_files (id, context, user_id, workspace_id, content_updated_at)
        VALUES ('file', 'workspace', 'user-a', 'workspace-a', '2026-10-03 01:02:03.456789')`
        } finally {
          await sql`ALTER TABLE workspace_files ENABLE TRIGGER workspace_files_content_version_millisecond`
        }
        await sql`INSERT INTO workspace_file_secret_provenance SELECT id, content_updated_at FROM workspace_files WHERE id = 'file'`
        const before = await sql`SELECT content_updated_at::text, secret_provenance_version, key
      FROM workspace_files WHERE id = 'file'`
        if (relationship === 'share') await share(sql, 'share', 'file', 'workspace-a', 'workspace')
        else
          await sql`INSERT INTO workspace_file_version (id, file_id, workspace_id) VALUES ('version', 'file', 'workspace-a')`
        expect(
          await sql`SELECT content_updated_at::text, secret_provenance_version, key
      FROM workspace_files WHERE id = 'file'`
        ).toEqual(before)
        if (relationship === 'share') {
          expect(await sql`SELECT resource_id, entity_id FROM public_share`).toEqual([
            { resource_id: 'file', entity_id: 'workspace-a' },
          ])
        } else {
          expect(await sql`SELECT file_id, workspace_id FROM workspace_file_version`).toEqual([
            { file_id: 'file', workspace_id: 'workspace-a' },
          ])
        }
        expect(
          await sql`SELECT f.content_updated_at = p.content_updated_at AS matches
      FROM workspace_files f JOIN workspace_file_secret_provenance p ON p.file_id = f.id`
        ).toEqual([{ matches: true }])
        await sql`UPDATE workspace_files SET original_name = 'renamed' WHERE id = 'file'`
        expect(
          await sql`SELECT content_updated_at::text, secret_provenance_version FROM workspace_files`
        ).toEqual([{ content_updated_at: '2026-10-03 01:02:03.456', secret_provenance_version: 1 }])
        await sql`UPDATE workspace_files SET content_updated_at = content_updated_at + INTERVAL '1 millisecond' WHERE id = 'file'`
        expect(await sql`SELECT secret_provenance_version FROM workspace_files`).toEqual([
          { secret_provenance_version: null },
        ])
      }
    )
  }

  check(
    'legacy file shares derive the exact workspace and reject a different target owner',
    async () => {
      await file('file', 'workspace-a', 'workspace')
      await expect(sql`INSERT INTO public_share (id, resource_type, resource_id, workspace_id, token)
      VALUES ('wrong', 'file', 'file', 'workspace-b', 'wrong')`).rejects.toMatchObject({
        code: '23514',
      })
      await sql`INSERT INTO public_share (id, resource_type, resource_id, workspace_id, token)
      VALUES ('legacy', 'file', 'file', 'workspace-a', 'legacy')`
      expect(await sql`SELECT entity_type, entity_id FROM public_share`).toEqual([
        { entity_type: 'workspace', entity_id: 'workspace-a' },
      ])
    }
  )

  check(
    'Project shares reject foreign, missing and nonfile targets without borrowing workspace ownership',
    async () => {
      await file()
      await expect(share(sql, 'wrong', 'file', 'project-b')).rejects.toMatchObject({
        code: '23514',
      })
      await expect(share(sql, 'missing', 'missing')).rejects.toMatchObject({ code: '23503' })
      await expect(sql`INSERT INTO public_share (id, resource_type, resource_id, token, entity_type, entity_id)
      VALUES ('folder', 'folder', 'file', 'folder', 'project', 'project-a')`).rejects.toMatchObject(
        { code: '23514' }
      )
      await share(sql)
      await expect(
        sql`UPDATE public_share SET entity_id = 'project-b' WHERE id = 'share'`
      ).rejects.toMatchObject({ code: '23514' })
      await expect(
        sql`UPDATE public_share SET resource_id = 'missing' WHERE id = 'share'`
      ).rejects.toMatchObject({ code: '23514' })
    }
  )

  check(
    'creator deletion and archive restore preserve a token; hard deletion invalidates it',
    async () => {
      await file()
      await share(sql)
      await sql.begin(async (tx) => {
        await tx`UPDATE workspace_files SET user_id = 'user-b' WHERE user_id = 'user-a'`
        await tx`DELETE FROM "user" WHERE id = 'user-a'`
      })
      expect(await sql`SELECT token, created_by FROM public_share`).toEqual([
        { token: 'share', created_by: null },
      ])
      await sql`UPDATE workspace_files SET deleted_at = now() WHERE id = 'file'`
      await sql`UPDATE workspace_files SET deleted_at = NULL WHERE id = 'file'`
      expect(await sql`SELECT token FROM public_share`).toEqual([{ token: 'share' }])
      await sql`DELETE FROM workspace_files WHERE id = 'file'`
      expect(await sql`SELECT id FROM public_share`).toEqual([])
    }
  )

  check(
    'workspace owner changes are refused while file shares exist, preserving links and configuration',
    async () => {
      await file('file', 'workspace-a', 'workspace')
      await share(sql, 'share', 'file', 'workspace-a', 'workspace')
      const before = await sql`SELECT * FROM public_share WHERE id = 'share'`
      await expect(
        sql`UPDATE workspace_files SET workspace_id = 'workspace-b' WHERE id = 'file'`
      ).rejects.toMatchObject({ code: '23514' })
      expect(await sql`SELECT * FROM public_share WHERE id = 'share'`).toEqual(before)
      expect(await sql`SELECT workspace_id FROM workspace_files WHERE id = 'file'`).toEqual([
        { workspace_id: 'workspace-a' },
      ])
      await sql.begin(async (tx) => {
        await tx`DELETE FROM public_share WHERE id = 'share'`
        await tx`UPDATE workspace_files SET workspace_id = 'workspace-b' WHERE id = 'file'`
      })
      expect(await sql`SELECT workspace_id FROM workspace_files WHERE id = 'file'`).toEqual([
        { workspace_id: 'workspace-b' },
      ])
      await sql`INSERT INTO public_share (id, resource_type, resource_id, workspace_id, token)
      VALUES ('legacy', 'folder', 'unregistered-legacy-target', 'workspace-a', 'legacy')`
      expect(await sql`SELECT entity_type, entity_id FROM public_share`).toEqual([
        { entity_type: 'workspace', entity_id: 'workspace-a' },
      ])
    }
  )

  for (const isolation of ['read committed', 'repeatable read'] as const) {
    for (const operation of ['deletion', 'owner change'] as const) {
      check(
        `${isolation}: file ${operation} waits for share insertion and preserves ownership`,
        async () => {
          await file('file', 'workspace-a', 'workspace')
          const snapshot = createDeferred<void>()
          const startMutation = createDeferred<void>()
          const pid = createDeferred<number>()
          const mutating = sql
            .begin(`isolation level ${isolation}`, async (tx) => {
              await tx`SELECT count(*) FROM public_share`
              snapshot.resolve()
              await startMutation.promise
              const [connection] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
              pid.resolve(connection.pid)
              if (operation === 'deletion') await tx`DELETE FROM workspace_files WHERE id = 'file'`
              else
                await tx`UPDATE workspace_files SET workspace_id = 'workspace-b' WHERE id = 'file'`
            })
            .then(
              () => null,
              (error: unknown) => error
            )
          await Promise.race([
            snapshot.promise,
            mutating.then((error) => {
              if (error) throw error
              throw new Error('Mutation ended before acquiring its snapshot')
            }),
          ])
          const inserted = createDeferred<number>()
          const release = createDeferred<void>()
          const inserting = sql.begin(async (tx) => {
            await share(tx, 'share', 'file', 'workspace-a', 'workspace')
            const [writer] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
            inserted.resolve(writer.pid)
            await release.promise
          })
          let waited = false
          try {
            await Promise.race([inserted.promise, inserting])
            startMutation.resolve()
            const mutationPid = await Promise.race([
              pid.promise,
              mutating.then((error) => {
                if (error) throw error
                throw new Error('Mutation ended before publishing its connection')
              }),
            ])
            waited = await waitForDatabaseLock(mutationPid, await inserted.promise)
          } finally {
            startMutation.resolve()
            release.resolve()
            await inserting
            await mutating
          }
          expect(waited, 'target mutation must wait for share insertion').toBe(true)
          const result = await mutating
          expect(
            await sql`SELECT share.id FROM public_share share
          LEFT JOIN workspace_files file ON file.id = share.resource_id
          WHERE share.resource_type = 'file' AND file.id IS NULL`
          ).toEqual([])
          if (isolation === 'repeatable read') expect(result).toMatchObject({ code: '40001' })
          else if (operation === 'deletion') expect(result).toBeNull()
          else expect(result).toMatchObject({ code: '23514' })
          if (operation === 'owner change') {
            expect(await sql`SELECT workspace_id FROM workspace_files WHERE id = 'file'`).toEqual([
              { workspace_id: 'workspace-a' },
            ])
            expect(await sql`SELECT token, entity_id FROM public_share WHERE id = 'share'`).toEqual(
              [{ token: 'share', entity_id: 'workspace-a' }]
            )
          }
          await sql`DELETE FROM workspace_files WHERE id = 'file'`
          expect(await sql`SELECT id FROM public_share`).toEqual([])
        }
      )
    }
    check(`${isolation}: a new share cannot commit behind target deletion`, async () => {
      await file()
      const deleted = createDeferred<number>()
      const release = createDeferred<void>()
      const deleting = sql.begin(async (tx) => {
        await tx`DELETE FROM workspace_files WHERE id = 'file'`
        const [writer] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
        deleted.resolve(writer.pid)
        await release.promise
      })
      await Promise.race([deleted.promise, deleting])
      const pid = createDeferred<number>()
      const inserting = sql
        .begin(`isolation level ${isolation}`, async (tx) => {
          const [connection] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
          pid.resolve(connection.pid)
          await tx`INSERT INTO public_share (id, resource_type, resource_id, token, entity_type, entity_id)
          VALUES ('share', 'file', 'file', 'share', 'project', 'project-a')`
        })
        .then(
          () => null,
          (error: unknown) => error
        )
      let waited = false
      try {
        const insertPid = await Promise.race([
          pid.promise,
          inserting.then((error) => {
            if (error) throw error
            throw new Error('Insertion ended before publishing its connection')
          }),
        ])
        waited = await waitForDatabaseLock(insertPid, await deleted.promise)
      } finally {
        release.resolve()
        await deleting
        await inserting
      }
      expect(waited, 'share insertion must wait for target deletion').toBe(true)
      expect(await inserting).toMatchObject({
        code: isolation === 'repeatable read' ? '40001' : '23503',
      })
      expect(await sql`SELECT id FROM public_share`).toEqual([])
    })
  }
})
