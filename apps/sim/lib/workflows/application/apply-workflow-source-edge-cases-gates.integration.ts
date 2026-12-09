/** `applyWorkflowSource` against real PostgreSQL: the second half of the source apply edge cases. */
import { db } from '@sim/db'
import {
  permissions,
  user,
  workflow,
  workflowBlocks,
  workflowDeploymentVersion,
  workflowSchedule,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { generateId } from '@sim/utils/id'
import { SOURCE_LIMITS } from '@sim/workflow-code/limits'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, vi } from 'vitest'
import { withPermissionGroupScope } from '@/lib/permission-groups/request-scope.server'
import {
  applyWorkflowSource,
  planWorkflowSource,
} from '@/lib/workflows/application/apply-workflow-source'
import {
  apply,
  canvasSubBlockWrite,
  check,
  edit,
  expectRejected,
  getInlineSource,
  getSource,
  raceUnderRowLock,
  registerSourceApplyFixture,
  rejection,
  SCORE_CODE,
  seedBlock,
  seedGraph,
  seedWorkflow,
  settledAuditRows,
  snapshot,
  withExtraBlock,
  workspaceId,
} from '@/lib/workflows/application/apply-workflow-source.test-helpers'
import { loadWorkflowDeploymentSnapshot } from '@/lib/workflows/persistence/utils'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)
/** The real check, counted: a dry run that changes the draft must not load its deployment twice. */
const draftDeploymentChecks = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/lib/workflows/deployment-status', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workflows/deployment-status')>()
  return {
    ...actual,
    readDeploymentDrift: (workflowId: string) => {
      draftDeploymentChecks.count += 1
      return actual.readDeploymentDrift(workflowId)
    },
  }
})

registerSourceApplyFixture(
  'WORKFLOW_SOURCE_APPLY_EDGE_CASES_GATES_REPORT_PATH',
  'workflow-source-apply-edge-cases-gates.json'
)

describe('source apply edge cases', () => {
  const readerId = generateId()
  const reader = createSessionPrincipal({ userId: readerId, sessionId: generateId() })

  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: readerId,
      name: 'Source apply reader',
      email: `${readerId}@source-apply.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(permissions).values({
      id: generateId(),
      userId: readerId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'read',
    })
  })

  afterAll(async () => {
    await db.delete(permissions).where(eq(permissions.userId, readerId))
    await db.delete(user).where(eq(user.id, readerId))
  })

  check(
    'a lock read in another workspace is stale, so its id for a vanished block is not reused',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const lockId = generateId()
      const { files, lock } = withExtraBlock(source, lockId)

      const fresh = await apply(source, files, { lock, dryRun: true })
      const stale = await apply(source, files, {
        lock,
        base: { ...source.base, workspaceId: generateId() },
        dryRun: true,
      })

      expect(fresh.mintedIds).toEqual({})
      expect(fresh.lock.blocks.extra?.id).toBe(lockId)
      expect(fresh.diagnostics.map((d) => d.code)).not.toContain('W_MAT_DELETED_SINCE_PULL')
      expect(stale.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'W_MAT_DELETED_SINCE_PULL', blockKey: 'extra' })
      )
      expect(stale.mintedIds.extra).toBeDefined()
      expect(stale.mintedIds.extra).not.toBe(lockId)
    }
  )

  check(
    'a lock copied from another workflow is ignored where it claims ids, keeping the stored ones',
    async () => {
      const target = await seedWorkflow()
      const other = await seedWorkflow()
      const source = await getSource(target.workflowId)
      const foreign = await getSource(other.workflowId)

      // Block ids only: the foreign lock's variable ids are another matter.
      const result = await apply(source, edit(source.files, '41 + 1', '41 + 2'), {
        lock: { ...foreign.lock, variables: source.lock.variables },
      })

      expect(result.applied).toBe(true)
      const claims = result.diagnostics.filter((d) => d.code === 'W_MAT_LOCK_ID_CLAIMED')
      expect(claims.length).toBeGreaterThan(0)
      for (const claim of claims) {
        expect(claim.message).toContain('the block keeps the id of the stored block it matches')
      }
      expect(result.mintedIds).toEqual({})
      const after = await snapshot(target.workflowId)
      expect(Object.keys(after.state?.blocks ?? {}).sort()).toEqual(
        [target.startId, target.scoreId].sort()
      )
    }
  )

  check('a lock id another workflow already stores is dropped and a new id is minted', async () => {
    const target = await seedWorkflow()
    const other = await seedWorkflow()
    const source = await getSource(target.workflowId)
    const { files, lock } = withExtraBlock(source, other.scoreId)

    const result = await apply(source, files, { lock })

    expect(result.applied).toBe(true)
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'W_MAT_LOCK_ID_CLAIMED',
        blockKey: 'extra',
        message: expect.stringContaining('a new id was minted'),
      })
    )
    const minted = result.mintedIds.extra
    expect(minted).toBeDefined()
    expect(minted).not.toBe(other.scoreId)
    const after = await snapshot(target.workflowId)
    expect(after.state?.blocks[minted ?? '']?.name).toBe('Extra')
    const [claimed] = await db
      .select({ workflowId: workflowBlocks.workflowId })
      .from(workflowBlocks)
      .where(eq(workflowBlocks.id, other.scoreId))
    expect(claimed.workflowId).toBe(other.workflowId)
  })

  check(
    'two applies racing on one base write once; the other answers 409 under the row lock',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const edits = ['return 31', 'return 32']

      const outcomes = await raceUnderRowLock(seeded.workflowId, () =>
        edits.map((code) => apply(source, edit(source.files, SCORE_CODE, code)))
      )

      const fulfilled = outcomes.flatMap((outcome, index) =>
        outcome.status === 'fulfilled' ? [index] : []
      )
      expect(fulfilled).toHaveLength(1)
      expect(rejection(outcomes.find((o) => o.status === 'rejected'))).toMatchObject({
        code: 'conflict',
      })
      const after = await snapshot(seeded.workflowId)
      expect(after.state?.blocks[seeded.scoreId]?.subBlocks.code?.value).toBe(edits[fulfilled[0]])
      expect(await settledAuditRows(seeded.workflowId, 1)).toHaveLength(1)
    }
  )

  check(
    'a canvas rename that commits while the apply waits is a 409 and the block keeps its id',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)

      const [outcome] = await raceUnderRowLock(
        seeded.workflowId,
        () => [apply(source, edit(source.files, SCORE_CODE, 'return 41'))],
        async (tx) => {
          await tx
            .update(workflowBlocks)
            .set({ updatedAt: new Date(), name: 'Scorer' })
            .where(eq(workflowBlocks.id, seeded.scoreId))
        }
      )

      expect(rejection(outcome)).toMatchObject({ code: 'conflict' })
      const after = await snapshot(seeded.workflowId)
      expect(after.state?.blocks[seeded.scoreId]?.name).toBe('Scorer')
      expect(after.state?.blocks[seeded.scoreId]?.subBlocks.code?.value).toBe(SCORE_CODE)
    }
  )

  check(
    'a stored value a migration rewrote between get and apply moves the fingerprint: 409',
    async () => {
      const start = seedBlock('start_trigger', 'Start')
      const writer = seedBlock('agent', 'Writer', {
        model: ['combobox', 'gpt-4o'],
        messages: ['messages-input', [{ role: 'user', content: 'hi' }]],
      })
      const workflowId = await seedGraph([start, writer])
      const source = await getInlineSource(workflowId)
      const [row] = await db
        .select({ subBlocks: workflowBlocks.subBlocks })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.id, writer.id))
      const subBlocks = row.subBlocks as Record<string, { value: unknown }>
      await db
        .update(workflowBlocks)
        .set({
          updatedAt: new Date(),
          subBlocks: { ...subBlocks, model: { ...subBlocks.model, value: 'gpt-4.1' } },
        })
        .where(eq(workflowBlocks.id, writer.id))
      const before = await snapshot(workflowId)

      await expect(
        apply(source, edit(source.files, "content: 'hi'", "content: 'hello'"))
      ).rejects.toMatchObject({
        code: 'conflict',
        currentFingerprint: expect.stringMatching(/^sf1:/),
      })
      expect(await snapshot(workflowId)).toEqual(before)
    }
  )

  check('a workflow archived while the apply waits on the row lock answers not found', async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)

    const [outcome] = await raceUnderRowLock(
      seeded.workflowId,
      () => [apply(source, edit(source.files, SCORE_CODE, 'return 51'))],
      async (tx) => {
        await tx
          .update(workflow)
          .set({ archivedAt: new Date() })
          .where(eq(workflow.id, seeded.workflowId))
      }
    )

    expect(rejection(outcome)).toMatchObject({ code: 'not_found' })
    const after = await snapshot(seeded.workflowId)
    expect(after.state?.blocks[seeded.scoreId]?.subBlocks.code?.value).toBe(SCORE_CODE)
  })

  check('a dry run against a stale base answers 200 with E_APPLY_STALE', async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)
    await canvasSubBlockWrite(db, seeded.scoreId, 'return 61')
    const before = await snapshot(seeded.workflowId)

    const result = await apply(source, edit(source.files, SCORE_CODE, 'return 62'), {
      dryRun: true,
    })

    expect(result.dryRun).toBe(true)
    expect(result.applied).toBe(false)
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'E_APPLY_STALE',
        severity: 'error',
        message: `Workflow "Source apply ${seeded.workflowId}" changed since this source was read. Get the source again, reapply your edit and retry.`,
      })
    )
    expect(result.base.fingerprint).toBe(source.base.fingerprint)
    expect(await snapshot(seeded.workflowId)).toEqual(before)
  })

  check('applying with the base a stale dry run returned still answers 409', async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)
    await canvasSubBlockWrite(db, seeded.scoreId, 'return 63')
    const files = edit(source.files, SCORE_CODE, 'return 64')
    const preview = await apply(source, files, { dryRun: true })
    const before = await snapshot(seeded.workflowId)

    await expect(
      apply(
        { workflowId: source.workflowId, lock: preview.lock, base: preview.base },
        preview.files
      )
    ).rejects.toMatchObject({ name: 'WorkflowSourceStaleError', code: 'conflict' })
    expect(files).toEqual(preview.files)
    expect(await snapshot(seeded.workflowId)).toEqual(before)
    expect(before.state?.blocks[seeded.scoreId]?.subBlocks.code?.value).toBe('return 63')
  })

  check('a workspace member with read access is refused and nothing is written', async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)
    const before = await snapshot(seeded.workflowId)

    await expect(
      withPermissionGroupScope(() =>
        applyWorkflowSource.execute({
          principal: reader,
          input: {
            workflowId: seeded.workflowId,
            files: edit(source.files, SCORE_CODE, 'return 71'),
            lock: source.lock,
            base: source.base,
          },
        })
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(await snapshot(seeded.workflowId)).toEqual(before)
  })

  check(
    'a plan is the dry run as a read: a reader gets it, it reports staleness, and it writes nothing',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const before = await snapshot(seeded.workflowId)
      const files = edit(source.files, SCORE_CODE, 'return 71')
      const plan = (base = source.base) =>
        withPermissionGroupScope(() =>
          planWorkflowSource.execute({
            principal: reader,
            input: { workflowId: seeded.workflowId, files, lock: source.lock, base },
          })
        )

      const planned = await plan()
      const dryRun = await apply(source, files, { dryRun: true })

      expect(planned).toMatchObject({ dryRun: true, applied: false })
      expect(planned.diff).toEqual(dryRun.diff)
      expect(planned.diagnostics).toEqual(dryRun.diagnostics)
      expect(planned.diff.blocks.modified.map((block) => block.id)).toEqual([seeded.scoreId])
      const stale = await plan({ ...source.base, fingerprint: `sf1:${'0'.repeat(64)}` })
      expect(stale.diagnostics.map((d) => d.code)).toContain('E_APPLY_STALE')
      expect(await snapshot(seeded.workflowId)).toEqual(before)
    }
  )

  check(
    'a schedule edited in source changes only the draft and reports needsRedeployment',
    async () => {
      const schedule = seedBlock('schedule', 'Every day', {
        scheduleType: ['dropdown', 'daily'],
        dailyTime: ['time-input', '09:00'],
        timezone: ['dropdown', 'UTC'],
      })
      const score = seedBlock('function', 'Score', { code: ['code', 'return 1'] })
      const workflowId = await seedGraph([schedule, score])
      const deployed = await loadWorkflowDeploymentSnapshot(workflowId)
      if (!deployed) throw new Error('The seeded draft has no deployment snapshot')
      const versionId = generateId()
      await db.insert(workflowDeploymentVersion).values({
        id: versionId,
        workflowId,
        version: 1,
        state: deployed,
        isActive: true,
      })
      await db.update(workflow).set({ isDeployed: true }).where(eq(workflow.id, workflowId))
      const nextRunAt = new Date('2030-01-01T09:00:00.000Z')
      await db.insert(workflowSchedule).values({
        id: generateId(),
        workflowId,
        deploymentVersionId: versionId,
        blockId: schedule.id,
        cronExpression: '0 9 * * *',
        nextRunAt,
        triggerType: 'schedule',
        timezone: 'UTC',
      })
      const source = await getSource(workflowId)

      const unchanged = await apply(source, source.files)
      const result = await apply(source, edit(source.files, "'09:00'", "'10:30'"))

      expect(unchanged.needsRedeployment).toBe(false)
      expect(result.applied).toBe(true)
      expect(result.needsRedeployment).toBe(true)
      const after = await snapshot(workflowId)
      expect(after.state?.blocks[schedule.id]?.subBlocks.dailyTime?.value).toBe('10:30')
      const [scheduleRow] = await db
        .select({
          cronExpression: workflowSchedule.cronExpression,
          nextRunAt: workflowSchedule.nextRunAt,
        })
        .from(workflowSchedule)
        .where(eq(workflowSchedule.workflowId, workflowId))
      expect(scheduleRow).toEqual({ cronExpression: '0 9 * * *', nextRunAt })
      const [version] = await db
        .select({ state: workflowDeploymentVersion.state })
        .from(workflowDeploymentVersion)
        .where(eq(workflowDeploymentVersion.id, versionId))
      expect(version.state).toEqual(deployed)
    }
  )

  check(
    'a dry run reports whether the draft it would write differs from the deployment',
    async () => {
      const start = seedBlock('start_trigger', 'Start')
      const writer = seedBlock('agent', 'Writer', {
        model: ['combobox', 'gpt-4o'],
        messages: ['messages-input', [{ role: 'user', content: 'hi' }]],
      })
      const score = seedBlock('function', 'Score', { code: ['code', 'return 1'] })
      const workflowId = await seedGraph([start, writer, score])
      const deployed = await loadWorkflowDeploymentSnapshot(workflowId)
      if (!deployed) throw new Error('The seeded draft has no deployment snapshot')
      await db.insert(workflowDeploymentVersion).values({
        id: generateId(),
        workflowId,
        version: 2,
        state: deployed,
        isActive: true,
      })
      await db.update(workflow).set({ isDeployed: true }).where(eq(workflow.id, workflowId))
      const source = await getSource(workflowId)
      const changed = edit(source.files, 'return 1', 'return 2')

      draftDeploymentChecks.count = 0
      const unchangedDryRun = await apply(source, source.files, { dryRun: true })
      // Only a dry run that leaves the draft as it is checks the stored draft's deployment.
      expect(draftDeploymentChecks.count).toBe(1)
      const changedDryRun = await apply(source, changed, { dryRun: true })
      expect(draftDeploymentChecks.count).toBe(1)
      const applied = await apply(source, changed)

      // Each answer names the live version it compared the draft against.
      expect(unchangedDryRun).toMatchObject({ deployedVersion: 2, needsRedeployment: false })
      expect(changedDryRun).toMatchObject({ deployedVersion: 2, needsRedeployment: true })
      expect(applied).toMatchObject({ deployedVersion: 2, needsRedeployment: true })

      const edited = await getSource(workflowId)
      const reverted = edit(edited.files, 'return 2', 'return 1')
      const revertDryRun = await apply(edited, reverted, { dryRun: true })
      const revert = await apply(edited, reverted)

      expect(revertDryRun).toMatchObject({ deployedVersion: 2, needsRedeployment: false })
      expect(revert).toMatchObject({ deployedVersion: 2, needsRedeployment: false })
    }
  )

  check(
    'a workflow never deployed reports no live version, which is not a draft matching one',
    async () => {
      const start = seedBlock('start_trigger', 'Start')
      const score = seedBlock('function', 'Score', { code: ['code', 'return 1'] })
      const workflowId = await seedGraph([start, score])
      const source = await getSource(workflowId)
      const changed = edit(source.files, 'return 1', 'return 2')

      for (const answer of [
        await apply(source, source.files, { dryRun: true }),
        await apply(source, changed, { dryRun: true }),
        await apply(source, changed),
      ]) {
        expect(answer).toMatchObject({ deployedVersion: null, needsRedeployment: false })
      }
    }
  )

  check(
    'a committed apply records one audit row carrying the client, git sha, repository and counts',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)

      const result = await apply(source, edit(source.files, SCORE_CODE, 'return 81'), {
        provenance: {
          client: 'cli',
          gitSha: '0123abcd',
          repo: 'https://github.com/acme/flows.git',
        },
      })

      const rows = await settledAuditRows(seeded.workflowId, 1)
      expect(rows).toHaveLength(1)
      expect(rows[0].metadata).toMatchObject({
        op: 'apply_source',
        client: 'cli',
        gitSha: '0123abcd',
        repo: 'https://github.com/acme/flows.git',
        blocksAdded: 0,
        blocksRemoved: 0,
        blocksModified: 1,
        sdkMajor: result.sdkMajor,
        catalogHash: result.base.catalogHash,
      })
    }
  )

  check('a get of a workflow over the block limit answers 413 before printing', async () => {
    const blocks = Array.from({ length: SOURCE_LIMITS.maxBlocks + 1 }, (_, i) =>
      seedBlock(i === 0 ? 'start_trigger' : 'function', i === 0 ? 'Start' : `Step ${i}`)
    )
    const workflowId = await seedGraph(blocks)

    await expect(getSource(workflowId)).rejects.toMatchObject({ code: 'payload_too_large' })
  })

  check('a get of a workflow nested past the depth cap answers 413', async () => {
    let body: unknown = 1
    for (let level = 0; level < 120; level++) body = { a: body }
    const workflowId = await seedGraph([
      seedBlock('start_trigger', 'Start'),
      seedBlock('api', 'Deep', {
        url: ['short-input', 'https://example.com'],
        body: ['code', JSON.stringify(body, null, 2)],
      }),
    ])

    await expect(getSource(workflowId)).rejects.toMatchObject({
      code: 'payload_too_large',
      message: expect.stringContaining('too deeply nested'),
    })
  })

  check('source over the byte limit is refused with 413 and nothing is written', async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)
    const before = await snapshot(seeded.workflowId)
    const oversized = `return '${'x'.repeat(SOURCE_LIMITS.maxTotalBytes)}'`

    const error = await expectRejected(
      apply(source, edit(source.files, SCORE_CODE, oversized)),
      'E_LIMIT_EXCEEDED'
    )

    expect(error.code).toBe('payload_too_large')
    expect(await snapshot(seeded.workflowId)).toEqual(before)
  })
})
