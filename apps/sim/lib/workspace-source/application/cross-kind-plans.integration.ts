import { db } from '@sim/db'
import { document, workflow } from '@sim/db/schema'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import { WORKSPACE_SOURCE_LIMITS } from '@sim/workspace-code/limits'
import { and, eq, isNull } from 'drizzle-orm'
import { describe, expect, vi } from 'vitest'
import {
  apply,
  crossKindSuite,
  findings,
  get,
  KINDS,
  newWorkspace,
  owner,
  ownerId,
  setUp,
  snapshot,
  TEXT,
} from '@/lib/workspace-source/application/cross-kind.test-helpers'

vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)
vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)
/** Lets a check run another apply while an apply plans, once its deletes are planned. */
const planGate = vi.hoisted(() => ({
  whilePlanning: undefined as (() => Promise<void>) | undefined,
}))
vi.mock('@/lib/workspace-source/application/in-use', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workspace-source/application/in-use')>()
  return {
    ...actual,
    checkDeletesInUse: async (...args: Parameters<typeof actual.checkDeletesInUse>) => {
      const whilePlanning = planGate.whilePlanning
      planGate.whilePlanning = undefined
      await whilePlanning?.()
      return actual.checkDeletesInUse(...args)
    },
  }
})

import { uploadKnowledgeDocument } from '@/lib/knowledge/application/documents'
import { createKnowledgeBase } from '@/lib/knowledge/application/knowledge-bases'
import { withPermissionGroupScope } from '@/lib/permission-groups/request-scope.server'
import { deleteTableUseCase } from '@/lib/table/application/tables'
import { uploadWorkspaceFile } from '@/lib/uploads/contexts/workspace/file-manager'
import { applyWorkflowSource } from '@/lib/workflows/application/apply-workflow-source'
import { readWorkflowSource } from '@/lib/workflows/application/read-workflow-source'
import { loadWorkflowFromNormalizedTables } from '@/lib/workflows/persistence/utils'
import { withBoundWorkspaceFindings } from '@/lib/workspace-source/api/route-policies'
import { applyWorkspaceSource } from '@/lib/workspace-source/application/apply-workspace-source'
import {
  findMissingSourceBlobs,
  stageSourceBlobs,
} from '@/lib/workspace-source/application/stage-blobs'
import {
  blobManifest,
  codes,
  refusal,
  stageBlobsAs,
} from '@/lib/workspace-source/application/workspace-source.test-helpers'
import { WorkspaceSourceBusyError } from '@/lib/workspace-source/lease/store'

const check = crossKindSuite(
  'WORKSPACE_SOURCE_CROSS_KIND_PLANS_REPORT_PATH',
  'workspace-source-cross-kind-plans.json'
)

/** A workflow that runs the workflow under `child`. */
function caller(name: string, child: string): string {
  return `// @sim-sdk 1
import { childWorkflow, runWorkflow, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('${name}', {}, () => {
  const start = trigger.start('Start', { inputFormat: {} })
  const run = runWorkflow('Run', { workflowId: childWorkflow('${child}') })
  start.to(run)
})
`
}

/** A parent that runs a child, beside the workflow every workspace keeps. */
const CHILD_AND_PARENT: Record<string, string> = {
  'workflows/parent/workflow.ts': caller('Parent', 'child'),
  'workflows/child/workflow.ts': `// @sim-sdk 1
import { trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Child', {}, () => {
  trigger.start('Start', { inputFormat: {} })
})
`,
  'workflows/keep/workflow.ts': TEXT['workflows/keep/workflow.ts'],
}

/** A child that always responds with a text `mobile` and a number `digits`. */
const PHONE_CHILD = `// @sim-sdk 1
import { response, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Normalize', {}, () => {
  const start = trigger.start('Start', { inputFormat: { phone: 'string', n: 'number' } })
  const reply = response('Reply', { body: { mobile: start.phone, digits: start.n } })
  start.to(reply)
})
`

/** A parent that responds with the fields of what `normalize` responds with. */
const PHONE_PARENT = `// @sim-sdk 1
import { childWorkflow, response, runWorkflow, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Parent', {}, () => {
  const start = trigger.start('Start', { inputFormat: { phone: 'string' } })
  const run = runWorkflow('Run', {
    workflowId: childWorkflow('normalize'),
    inputMapping: { phone: start.phone },
  })
  const reply = response('Reply', {
    body: { mobile: run.result.data.mobile, digits: run.result.data.digits },
  })
  start.to(run)
  run.to(reply)
})
`

/** A child that always responds with a text `text` and a number `n`. */
const TEXT_CHILD = `// @sim-sdk 1
import { response, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('C', {}, () => {
  const start = trigger.start('Start', { inputFormat: { phone: 'string', n: 'number' } })
  const reply = response('Reply', { body: { text: start.phone, n: start.n } })
  start.to(reply)
})
`

/** A workflow that responds with the `text` and `n` the workflow under `child` responds with. */
function forwarder(name: string, child: string): string {
  return `// @sim-sdk 1
import { childWorkflow, response, runWorkflow, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('${name}', {}, () => {
  const start = trigger.start('Start', { inputFormat: { phone: 'string' } })
  const call = runWorkflow('Call', {
    workflowId: childWorkflow('${child}'),
    inputMapping: { phone: start.phone },
  })
  const reply = response('Reply', {
    body: { text: call.result.data.text, n: call.result.data.n },
  })
  start.to(call)
  call.to(reply)
})
`
}

/** {@link PHONE_CHILD} with an Agent on the way to its Response, holding a literal secret. */
const SECRET_PHONE_CHILD = `// @sim-sdk 1
import { agent, response, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Normalize', {}, () => {
  const start = trigger.start('Start', { inputFormat: { phone: 'string', n: 'number' } })
  const answer = agent('Answer', { model: 'gpt-4o', messages: [], apiKey: 'placeholder-not-a-real-key' })
  const reply = response('Reply', { body: { mobile: start.phone, digits: start.n } })
  start.to(answer)
  answer.to(reply)
})
`

/**
 * The Response data workflow `workflowId` stores, each field's raw JSON text by key: a quoted
 * reference keeps its quotes, a bare one is the reference alone.
 */
async function responseData(workflowId: string): Promise<Record<string, string>> {
  const loaded = await loadWorkflowFromNormalizedTables(workflowId)
  const reply = Object.values(loaded?.blocks ?? {}).find((block) => block.type === 'response')
  const data = reply?.subBlocks.data?.value
  if (typeof data !== 'string') throw new Error('The Response block stores no data')
  return Object.fromEntries(
    [...data.matchAll(/"(\w+)": ("?<[^>]+>"?)/g)].map(([, key, value]) => [key, value])
  )
}

/** The workflow ids the Run Workflow blocks of workflow `workflowId` store. */
async function runsWorkflow(workflowId: string): Promise<string[]> {
  const loaded = await loadWorkflowFromNormalizedTables(workflowId)
  return Object.values(loaded?.blocks ?? {}).flatMap((block) => {
    const value = block.subBlocks.workflowId?.value
    return typeof value === 'string' ? [value] : []
  })
}

describe('workspace source across kinds', () => {
  check('workspace files and knowledge documents hash within one per-request budget', async () => {
    const workspaceId = await newWorkspace()
    const size = Math.floor(WORKSPACE_SOURCE_LIMITS.maxHashBytesPerRequest / 2.5)
    for (const name of ['a.txt', 'b.txt']) {
      await uploadWorkspaceFile(
        workspaceId,
        ownerId,
        Buffer.alloc(size, name),
        name,
        'text/plain',
        {
          notifyWorkspaceChange: false,
        }
      )
    }
    const { knowledgeBase: created } = await createKnowledgeBase.execute({
      principal: owner,
      input: { workspaceId, name: 'Policies' },
    })
    const buffer = Buffer.alloc(size, 'c')
    const { document: uploaded } = await uploadKnowledgeDocument.execute({
      principal: owner,
      input: {
        knowledgeBaseId: created.id,
        file: { buffer, filename: 'c.txt', fileSize: size, mimeType: 'text/plain' },
      },
    })
    // An older document, uploaded before its hash was recorded, is hashed from its bytes.
    await db.update(document).set({ fileSha256: null }).where(eq(document.id, uploaded.id))

    const read = await get(workspaceId)

    expect(read.blobs).toHaveLength(3)
    expect(read.blobs.filter((blob) => blob.sha256 === undefined)).toHaveLength(1)
  })

  check('refuses a staging request carrying more binary bytes than one request may', async () => {
    const workspaceId = await newWorkspace()
    const size = Math.floor(WORKSPACE_SOURCE_LIMITS.maxBlobBytesPerRequest / 2.5)
    const blobs = blobManifest(
      Object.fromEntries(
        ['a', 'b', 'c'].map((name) => [`files/${name}.bin`, Buffer.alloc(size, name)])
      ),
      () => true
    )

    const refused = await withPermissionGroupScope(() =>
      stageSourceBlobs.execute({
        principal: owner,
        input: {
          workspaceId,
          blobs: blobs.map((blob) => ({
            sha256: blob.sha256,
            content: Buffer.from(blob.content ?? '', 'base64'),
          })),
        },
      })
    ).then(
      () => null,
      (error: unknown) => error
    )

    expect(refused).toMatchObject({ code: 'payload_too_large' })
    const missing = await withPermissionGroupScope(() =>
      findMissingSourceBlobs.execute({
        principal: owner,
        input: { workspaceId, blobs: blobs.map(({ sha256, size }) => ({ sha256, size })) },
      })
    )
    expect(missing.missing).toHaveLength(3)

    const [alone] = blobManifest(
      { 'files/alone.bin': Buffer.alloc(WORKSPACE_SOURCE_LIMITS.maxBlobBytes, 'd') },
      () => true
    )
    await stageBlobsAs(owner, workspaceId, [{ sha256: alone.sha256, content: alone.content ?? '' }])
    const stillMissing = await withPermissionGroupScope(() =>
      findMissingSourceBlobs.execute({
        principal: owner,
        input: { workspaceId, blobs: [{ sha256: alone.sha256, size: alone.size }] },
      })
    )
    expect(stillMissing.missing).toEqual([])
  })

  check('a plan already refused authorizes no change', async () => {
    const { workspaceId, dir, base } = await setUp()
    const files = {
      ...Object.fromEntries(
        Object.entries(dir.files).filter(([path]) => path !== 'tables/leads.ts')
      ),
      'workflows/ingest/workflow.ts': TEXT['workflows/ingest/workflow.ts'].replace(
        "{ email: 'string' }",
        "{ email: 'string', name: 'string' }"
      ),
    }
    const authorize = vi.spyOn(deleteTableUseCase, 'authorize')
    let calls = -1

    const refused = await refusal(
      apply(workspaceId, { ...dir, files }, { base, allowDelete: true }).finally(() => {
        calls = authorize.mock.calls.length
        authorize.mockRestore()
      })
    )

    expect(findings(refused.diagnostics, 'error')).toEqual(['E_PLAN_REF_DELETED workflow:ingest'])
    expect(calls).toBe(0)
  })

  check('a plan reports at most 1000 findings, and one more that counts the rest', async () => {
    const workspaceId = await newWorkspace()
    const files = Object.fromEntries(
      Array.from({ length: 1_500 }, (_, index) => [`misc/${index}.ts`, ''])
    )

    const planned = await withPermissionGroupScope(() =>
      applyWorkspaceSource.execute({
        principal: owner,
        input: { workspaceId, files, kinds: KINDS, dryRun: true },
      })
    )

    const answered = withBoundWorkspaceFindings(planned).diagnostics
    expect(answered).toHaveLength(1_001)
    expect(answered.at(-1)).toMatchObject({
      code: 'I_FINDINGS_TRUNCATED',
      severity: 'info',
      message: expect.stringContaining('500 more (500 of them errors)'),
    })
    // More errors than one answer lists still refuse as what they are, never as too large.
    const refused = await refusal(
      withPermissionGroupScope(() =>
        applyWorkspaceSource.execute({
          principal: owner,
          input: { workspaceId, files, kinds: KINDS },
        })
      )
    )
    expect(refused.code).toBe('validation')
    // A size limit found after the first 1000 errors still classes the refusal as too large.
    const oversized = await refusal(
      withPermissionGroupScope(() =>
        applyWorkspaceSource.execute({
          principal: owner,
          input: {
            workspaceId,
            files: {
              ...files,
              'tables/big.ts': 'x'.repeat(WORKSPACE_SOURCE_LIMITS.maxDeclarationBytes + 1),
            },
            kinds: KINDS,
          },
        })
      )
    )
    expect(oversized.code).toBe('payload_too_large')
    expect(codes(oversized.diagnostics)).toContain('E_LIMIT_EXCEEDED')
  })

  check(
    'a plan over 1000 info findings still applies, and its answer keeps every warning while it cuts infos',
    async () => {
      const workspaceId = await newWorkspace()
      const notes = Array.from(
        { length: 230 },
        (_, index) => `  note('Note ${index}', { content: 'n' })`
      ).join('\n')
      const files: Record<string, string> = {}
      for (let index = 0; index < 5; index++) {
        files[`workflows/bulk-${index}/workflow.ts`] = `// @sim-sdk 1
import { note, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Bulk ${index}', {}, () => {
  trigger.start('Start', { inputFormat: {} })
${notes}
})
`
      }
      files['workflows/secret/workflow.ts'] = `// @sim-sdk 1
import { agent, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Secret', {}, () => {
  const start = trigger.start('Start', {})
  const answer = agent('Answer', { model: 'gpt-4o', messages: [], apiKey: 'placeholder-not-a-real-key' })
  start.to(answer)
})
`

      const result = await apply(workspaceId, { files, blobs: {} })

      expect(codes(result.diagnostics)).toEqual([])
      expect(result.failed).toBeUndefined()
      expect(result.applied).toHaveLength(6)
      const answered = withBoundWorkspaceFindings(result).diagnostics
      expect(codes(answered, 'warning')).toContain('W_LITERAL_SECRET')
      expect(codes(answered, 'info')).toContain('I_FINDINGS_TRUNCATED')
    }
  )

  check(
    'refuses deleting a child workflow an unchanged declared parent runs, and warns for one outside the directory',
    async () => {
      const workspaceId = await newWorkspace()
      const created = await apply(workspaceId, { files: CHILD_AND_PARENT, blobs: {} })
      expect(created.failed).toBeUndefined()
      const read = await get(workspaceId)
      const childId = read.base.resources['workflow:child']?.id
      const parentId = read.base.resources['workflow:parent']?.id
      if (!childId || !parentId) throw new Error('The workflows were not created')
      const baseOnly = (key: string) =>
        Object.fromEntries(
          Object.entries(read.files).filter(([path]) =>
            path.startsWith(`workflows/${key}/.sim/base.json`)
          )
        )
      const before = await snapshot(workspaceId)

      // The parent stays declared and unchanged; the child folder is gone.
      const refused = await refusal(
        apply(
          workspaceId,
          { files: { ...baseOnly('parent'), ...baseOnly('keep') }, blobs: {} },
          { base: read.base, allowDelete: true }
        )
      )
      expect(findings(refused.diagnostics, 'error')).toEqual(['E_PLAN_REF_DELETED workflow:parent'])
      expect(await snapshot(workspaceId)).toEqual(before)

      // The parent is on the server but outside the directory (and its base).
      const { 'workflow:parent': _parent, ...resources } = read.base.resources
      const outside = await apply(
        workspaceId,
        { files: baseOnly('keep'), blobs: {} },
        { base: { ...read.base, resources }, allowDelete: true, dryRun: true }
      )
      expect(codes(outside.diagnostics)).toEqual([])
      const warning = outside.diagnostics.find((finding) => finding.code === 'W_RESOURCE_IN_USE')
      expect(warning).toMatchObject({ kind: 'workflow', key: 'child' })
      expect(warning?.message).toContain('"Parent"')
      expect(outside.plan.find((change) => change.key === 'child')).toMatchObject({
        action: 'delete',
        destructive: { counts: { workflows: 1 } },
      })
    }
  )

  check(
    'no apply saves a workflow using a resource while another apply plans its delete',
    async () => {
      const workspaceId = await newWorkspace()
      const { 'workflows/parent/workflow.ts': parentFile, ...childAndKeep } = CHILD_AND_PARENT
      const created = await apply(workspaceId, { files: childAndKeep, blobs: {} })
      expect(created.failed).toBeUndefined()
      const read = await get(workspaceId)
      const keep = Object.fromEntries(
        Object.entries(read.files).filter(([path]) => path.startsWith('workflows/keep/'))
      )

      // While the delete of the child is planned, another apply tries to save a parent that runs
      // it: it is refused, so the delete never breaks a workflow its plan did not see.
      let concurrent: unknown = null
      planGate.whilePlanning = async () => {
        concurrent = await apply(workspaceId, {
          files: { 'workflows/parent/workflow.ts': parentFile },
          blobs: {},
        }).then(
          () => null,
          (error: unknown) => error
        )
      }
      const deleted = await apply(
        workspaceId,
        { files: keep, blobs: {} },
        { base: read.base, allowDelete: true }
      )
      expect(planGate.whilePlanning).toBeUndefined()
      expect(concurrent).toBeInstanceOf(WorkspaceSourceBusyError)
      expect(deleted.failed).toBeUndefined()
      expect(deleted.applied).toMatchObject([{ kind: 'workflow', key: 'child', action: 'delete' }])
      const live = await db
        .select({ name: workflow.name })
        .from(workflow)
        .where(and(eq(workflow.workspaceId, workspaceId), isNull(workflow.archivedAt)))
      expect(live.map((row) => row.name)).toEqual(['Keep'])
    }
  )

  check(
    'refuses deleting a child workflow an edited parent still runs, and deletes one that runs only itself',
    async () => {
      const workspaceId = await newWorkspace()
      const files = {
        ...CHILD_AND_PARENT,
        'workflows/self/workflow.ts': caller('Self', 'self'),
      }
      const created = await apply(workspaceId, { files, blobs: {} })
      expect(created.failed).toBeUndefined()
      const selfId = created.base.resources['workflow:self']?.id
      if (!selfId) throw new Error('The workflow was not created')
      expect(await runsWorkflow(selfId)).toEqual([selfId])
      const read = await get(workspaceId)
      const folder = (key: string) =>
        Object.fromEntries(
          Object.entries(read.files).filter(([path]) => path.startsWith(`workflows/${key}/`))
        )
      const parent = folder('parent')
      const entry = 'workflows/parent/workflow.ts'
      const before = await snapshot(workspaceId)

      // The parent is edited (renamed) but still runs the child, whose folder is gone.
      const edited = {
        ...folder('keep'),
        ...folder('self'),
        ...parent,
        [entry]: parent[entry].replace("workflow('Parent'", "workflow('Parent v2'"),
      }
      const refused = await refusal(
        apply(workspaceId, { files: edited, blobs: {} }, { base: read.base, allowDelete: true })
      )
      expect(findings(refused.diagnostics, 'error')).toEqual(['E_PLAN_REF_DELETED workflow:parent'])
      expect(await snapshot(workspaceId)).toEqual(before)

      // A workflow that runs only itself is no user of itself: deleting it is clean.
      const deleted = await apply(
        workspaceId,
        { files: { ...folder('keep'), ...parent, ...folder('child') }, blobs: {} },
        { base: read.base, allowDelete: true }
      )
      expect(codes(deleted.diagnostics)).toEqual([])
      expect(codes(deleted.diagnostics, 'warning')).not.toContain('W_RESOURCE_IN_USE')
      expect(deleted.applied).toMatchObject([{ kind: 'workflow', key: 'self', action: 'delete' }])
    }
  )

  check(
    'creates a parent and the child it runs in one apply, whatever the folder order',
    async () => {
      for (const [parentKey, childKey] of [
        ['parent', 'child'],
        ['a-parent', 'z-child'],
      ]) {
        const workspaceId = await newWorkspace()
        const files = {
          [`workflows/${parentKey}/workflow.ts`]: caller('Parent', childKey),
          [`workflows/${childKey}/workflow.ts`]: CHILD_AND_PARENT['workflows/child/workflow.ts'],
        }

        const dryRun = await apply(workspaceId, { files, blobs: {} }, { dryRun: true })
        expect(codes(dryRun.diagnostics)).toEqual([])
        const result = await apply(workspaceId, { files, blobs: {} })

        expect(result.failed).toBeUndefined()
        const childId = result.base.resources[`workflow:${childKey}`]?.id
        const parentId = result.base.resources[`workflow:${parentKey}`]?.id
        if (!childId || !parentId) throw new Error('The workflows were not created')
        expect(await runsWorkflow(parentId)).toEqual([childId])
      }
    }
  )

  check('creates two workflows that run each other in one apply', async () => {
    const workspaceId = await newWorkspace()
    const files = {
      'workflows/ping/workflow.ts': caller('Ping', 'pong'),
      'workflows/pong/workflow.ts': caller('Pong', 'ping'),
    }

    const dryRun = await apply(workspaceId, { files, blobs: {} }, { dryRun: true })
    expect(codes(dryRun.diagnostics)).toEqual([])
    const result = await apply(workspaceId, { files, blobs: {} })

    expect(result.failed).toBeUndefined()
    const ping = result.base.resources['workflow:ping']?.id
    const pong = result.base.resources['workflow:pong']?.id
    if (!ping || !pong) throw new Error('The workflows were not created')
    expect(await runsWorkflow(ping)).toEqual([pong])
    expect(await runsWorkflow(pong)).toEqual([ping])
    const read = await get(workspaceId)
    expect(read.files['workflows/ping/workflow.ts']).toContain("childWorkflow('pong')")
  })

  check(
    "types a call's result.data fields by the child's Response data, as submitted or as stored",
    async () => {
      const workspaceId = await newWorkspace()
      const files = {
        'workflows/parent/workflow.ts': PHONE_PARENT,
        'workflows/normalize/workflow.ts': PHONE_CHILD,
      }

      const dryRun = await apply(workspaceId, { files, blobs: {} }, { dryRun: true })
      expect(codes(dryRun.diagnostics, 'warning')).not.toContain('W_JSON_REF_UNTYPED')
      const created = await apply(workspaceId, { files, blobs: {} })
      expect(created.failed).toBeUndefined()
      const parentId = created.base.resources['workflow:parent']?.id
      if (!parentId) throw new Error('The parent was not created')
      expect(await responseData(parentId)).toEqual({
        mobile: '"<run.result.data.mobile>"',
        digits: '<run.result.data.digits>',
      })

      const read = await get(workspaceId)
      const printed = read.files['workflows/parent/workflow.ts']
      expect(printed).toContain(
        'body: { mobile: t`${run.result.data.mobile}`, digits: run.result.data.digits }'
      )
      const single = await withPermissionGroupScope(() =>
        readWorkflowSource.execute({ principal: owner, input: { workflowId: parentId } })
      )
      expect(single.files['workflow.ts']).toBe(printed)

      // A single-workflow apply types the call by the child as stored.
      const edited = await withPermissionGroupScope(() =>
        applyWorkflowSource.execute({
          principal: owner,
          input: {
            workflowId: parentId,
            files: {
              ...single.files,
              'workflow.ts': printed.replace(
                'digits: run.result.data.digits',
                'digits: run.result.data.digits, again: run.result.data.mobile'
              ),
            },
            lock: single.lock,
            base: single.base,
          },
        })
      )
      expect(codes(edited.diagnostics, 'warning')).not.toContain('W_JSON_REF_UNTYPED')
      expect(await responseData(parentId)).toEqual({
        mobile: '"<run.result.data.mobile>"',
        digits: '<run.result.data.digits>',
        again: '"<run.result.data.mobile>"',
      })
      expect(edited.files['workflow.ts']).toContain('again: t`${run.result.data.mobile}`,')
    }
  )

  check(
    'types a call by a field its child forwards from a grandchild, on apply, get and reapply alike',
    async () => {
      const workspaceId = await newWorkspace()
      const files = {
        'workflows/a/workflow.ts': forwarder('A', 'b'),
        'workflows/b/workflow.ts': forwarder('B', 'c'),
        'workflows/c/workflow.ts': TEXT_CHILD,
      }
      const typed = { text: '"<call.result.data.text>"', n: '<call.result.data.n>' }

      const dryRun = await apply(workspaceId, { files, blobs: {} }, { dryRun: true })
      expect(codes(dryRun.diagnostics, 'warning')).not.toContain('W_JSON_REF_UNTYPED')
      const created = await apply(workspaceId, { files, blobs: {} })
      expect(created.failed).toBeUndefined()
      const id = (key: string) => {
        const entry = created.base.resources[`workflow:${key}`]
        if (!entry) throw new Error(`${key} was not created`)
        return entry.id
      }
      expect(await responseData(id('a'))).toEqual(typed)
      expect(await responseData(id('b'))).toEqual(typed)

      const read = await get(workspaceId)
      const printed = read.files['workflows/a/workflow.ts']
      expect(printed).toContain(
        'body: { text: t`${call.result.data.text}`, n: call.result.data.n }'
      )
      const single = await withPermissionGroupScope(() =>
        readWorkflowSource.execute({ principal: owner, input: { workflowId: id('a') } })
      )
      expect(single.files['workflow.ts']).toBe(printed)

      // Every folder sent with its files, so each child is typed as submitted, through the chain.
      const reapplied = await apply(
        workspaceId,
        { files: read.files, blobs: {} },
        { base: read.base }
      )
      expect(reapplied.failed).toBeUndefined()
      expect(codes(reapplied.diagnostics, 'warning')).not.toContain('W_JSON_REF_UNTYPED')
      expect(await responseData(id('a'))).toEqual(typed)
    }
  )

  check(
    'types a call by a child sent with a stored() secret, as the directory check types it',
    async () => {
      const workspaceId = await newWorkspace()
      const files = {
        'workflows/parent/workflow.ts': PHONE_PARENT,
        'workflows/normalize/workflow.ts': SECRET_PHONE_CHILD,
      }
      const created = await apply(workspaceId, { files, blobs: {} })
      expect(created.failed).toBeUndefined()
      const parentId = created.base.resources['workflow:parent']?.id
      if (!parentId) throw new Error('The parent was not created')
      const typed = { mobile: '"<run.result.data.mobile>"', digits: '<run.result.data.digits>' }
      expect(await responseData(parentId)).toEqual(typed)

      const read = await get(workspaceId)
      expect(read.files['workflows/normalize/workflow.ts']).toContain('apiKey: stored()')
      const reapplied = await apply(
        workspaceId,
        { files: read.files, blobs: {} },
        { base: read.base }
      )
      expect(reapplied.failed).toBeUndefined()
      expect(codes(reapplied.diagnostics, 'warning')).not.toContain('W_JSON_REF_UNTYPED')
      expect(await responseData(parentId)).toEqual(typed)
    }
  )

  check(
    'types a call by a child sent holding a block type the workspace catalog no longer offers',
    async () => {
      const workspaceId = await newWorkspace()
      const files = {
        'workflows/a/workflow.ts': forwarder('A', 'c'),
        'workflows/c/workflow.ts': TEXT_CHILD,
      }
      const created = await apply(workspaceId, { files, blobs: {} })
      expect(created.failed).toBeUndefined()
      const parentId = created.base.resources['workflow:a']?.id
      const childId = created.base.resources['workflow:c']?.id
      if (!parentId || !childId) throw new Error('The workflows were not created')

      // `thinking` is hidden from the toolbar, so only the child's own catalog declares it.
      const child = await loadWorkflowFromNormalizedTables(childId)
      const blockOf = (type: string) =>
        Object.values(child?.blocks ?? {}).find((block) => block.type === type)?.id
      const startId = blockOf('start_trigger')
      const replyId = blockOf('response')
      if (!child || !startId || !replyId) throw new Error('The child was not stored')
      const thinkingId = generateId()
      const saved = await saveWorkflowToNormalizedTables(childId, {
        ...child,
        edges: [
          ...child.edges,
          { id: generateId(), source: startId, target: thinkingId },
          { id: generateId(), source: thinkingId, target: replyId },
        ],
        blocks: {
          ...child.blocks,
          [thinkingId]: {
            id: thinkingId,
            type: 'thinking',
            name: 'Ponder',
            position: { x: 0, y: 200 },
            subBlocks: { thought: { id: 'thought', type: 'long-input', value: 'Think first' } },
            outputs: {},
            enabled: true,
          },
        },
      })
      if (!saved.success) throw new Error(`Seeding the child failed: ${saved.error}`)

      const read = await get(workspaceId)
      expect(read.files['workflows/c/workflow.ts']).toContain('Ponder')
      const reapplied = await apply(
        workspaceId,
        {
          files: {
            ...read.files,
            'workflows/a/workflow.ts': read.files['workflows/a/workflow.ts'].replace(
              'n: call.result.data.n',
              'n: call.result.data.n, again: call.result.data.text'
            ),
          },
          blobs: {},
        },
        { base: read.base }
      )
      expect(reapplied.failed).toBeUndefined()
      expect(codes(reapplied.diagnostics, 'warning')).not.toContain('W_JSON_REF_UNTYPED')
      expect(await responseData(parentId)).toEqual({
        text: '"<call.result.data.text>"',
        n: '<call.result.data.n>',
        again: '"<call.result.data.text>"',
      })
    }
  )

  check(
    'renaming the key of a table or a tool is reported as a key rename, not a taken name',
    async () => {
      const { workspaceId, dir, base } = await setUp()
      const before = await snapshot(workspaceId)
      const renamed = (from: string, to: string) =>
        Object.fromEntries(
          Object.entries(dir.files).map(([path, text]) =>
            path.startsWith(from)
              ? [path.replace(from, to), text.replaceAll("'./lookup.js'", "'./orders.js'")]
              : [path, text]
          )
        )

      for (const [files, address] of [
        [renamed('tables/leads.ts', 'tables/customers.ts'), 'table:customers'],
        [renamed('tools/lookup', 'tools/orders'), 'custom-tool:orders'],
      ] as const) {
        const dryRun = await apply(
          workspaceId,
          { files, blobs: dir.blobs },
          { base, allowDelete: true, dryRun: true }
        )
        expect(findings(dryRun.diagnostics, 'error')).toEqual([`E_KEY_RENAMED ${address}`])
        expect(dryRun.plan.filter((change) => change.action === 'delete')).toEqual([])
      }
      expect(await snapshot(workspaceId)).toEqual(before)
    }
  )
})
