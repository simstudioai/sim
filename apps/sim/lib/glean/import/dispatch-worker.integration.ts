/**
 * Dispatch from inside a Trigger.dev worker, over real PostgreSQL: the schedule sweep runs in the
 * outbox task and a share continues from the import task, and a worker has no `TRIGGER_DEV_ENABLED`.
 * Work left in that process would freeze once its task returns, so each must start a task instead.
 */
import { db } from '@sim/db'
import { sourceImport, sourceImportRun } from '@sim/db/schema'
import { triggerSdkMock, triggerSdkMockFns } from '@sim/testing/mocks/trigger-sdk.mock'
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@trigger.dev/sdk', () => triggerSdkMock)
vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isTriggerDevEnabled: false,
}))
vi.mock('@/lib/core/async-jobs/region', () => ({ resolveTriggerRegion: async () => undefined }))
vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)

import {
  markInsideTriggerRun,
  resetInsideTriggerRunForTests,
} from '@/lib/core/config/trigger-runtime'
import { IMPORT_SOURCE } from '@/lib/glean/import/conditions'
import { dispatchRun } from '@/lib/glean/import/dispatch'
import { GLEAN_IMPORT_TASK_ID } from '@/lib/glean/import/events'
import { addPerson, withGleanFixtures } from '@/lib/glean/import/fixtures.test-helpers'
import { startRun } from '@/lib/glean/import/runs'
import { sweepGleanImports } from '@/lib/glean/import/sweep'

withGleanFixtures()

const { mockTasksTrigger } = triggerSdkMockFns

beforeAll(() => markInsideTriggerRun())
afterAll(() => resetInsideTriggerRunForTests())
beforeEach(() => mockTasksTrigger.mockClear())

const triggeredRunIds = () =>
  mockTasksTrigger.mock.calls
    .filter(([id]) => id === GLEAN_IMPORT_TASK_ID)
    .map(([, payload]) => (payload as { runId: string }).runId)

it('hands an import the schedule starts to a task of its own', async () => {
  const person = await addPerson({ withWorkspace: false })
  const importId = generateId()
  await db.insert(sourceImport).values({
    id: importId,
    organizationId: person.organizationId,
    userId: person.userId,
    source: IMPORT_SOURCE,
    keepImporting: true,
    nextRunAt: new Date(0),
  })

  await sweepGleanImports()

  const [started] = await db
    .select({ id: sourceImportRun.id, trigger: sourceImportRun.trigger })
    .from(sourceImportRun)
    .where(eq(sourceImportRun.importId, importId))
  expect(started.trigger).toBe('scheduled')
  expect(triggeredRunIds()).toContain(started.id)
})

it('queues the next share of a run on a task that starts when it is due', async () => {
  const person = await addPerson({ withWorkspace: false })
  const { run } = await startRun(person, 'manual')
  const resumeAt = new Date(Date.now() + 60_000)

  await dispatchRun(run.id, resumeAt)

  expect(triggeredRunIds()).toEqual([run.id])
  expect(mockTasksTrigger.mock.lastCall?.[2]).toMatchObject({ delay: resumeAt })
})
