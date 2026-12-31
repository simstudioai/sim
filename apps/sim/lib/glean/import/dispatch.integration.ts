/**
 * How a run gets its worker from the fleet, over real PostgreSQL with only the fleet made up: one
 * organization's imports never hold up another's, nor the schedule someone who is waiting.
 */
import { db } from '@sim/db'
import { sourceImport } from '@sim/db/schema'
import {
  triggerAvailabilityMock,
  triggerAvailabilityMockFns,
} from '@sim/testing/mocks/trigger-availability.mock'
import { triggerSdkMock, triggerSdkMockFns } from '@sim/testing/mocks/trigger-sdk.mock'
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import type { TriggerOptions } from '@trigger.dev/sdk'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('@trigger.dev/sdk', () => triggerSdkMock)
vi.mock('@/lib/core/config/trigger-availability', () => triggerAvailabilityMock)
vi.mock('@/lib/core/async-jobs/region', () => ({ resolveTriggerRegion: async () => undefined }))
vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)

import { IMPORT_SOURCE } from '@/lib/glean/import/conditions'
import { dispatchRun } from '@/lib/glean/import/dispatch'
import { addPerson, withGleanFixtures } from '@/lib/glean/import/fixtures.test-helpers'
import type { GleanImportRunTrigger } from '@/lib/glean/import/ledger'
import { startRun } from '@/lib/glean/import/runs'

withGleanFixtures()

const { mockIdempotencyKeysCreate, mockTasksTrigger } = triggerSdkMockFns

beforeEach(() => {
  triggerAvailabilityMockFns.mockIsTriggerAvailable.mockReturnValue(true)
  mockTasksTrigger.mockClear()
  mockIdempotencyKeysCreate.mockClear()
})

async function dispatched(trigger: GleanImportRunTrigger) {
  const person = await addPerson({ withWorkspace: false })
  if (trigger === 'scheduled') {
    await db.insert(sourceImport).values({
      id: generateId(),
      organizationId: person.organizationId,
      userId: person.userId,
      source: IMPORT_SOURCE,
      nextRunAt: new Date(0),
    })
  }
  const { run } = await startRun(person, trigger)
  await dispatchRun(run.id)
  const [, payload, options] = mockTasksTrigger.mock.lastCall ?? []
  expect(payload).toEqual({ runId: run.id })
  return { person, runId: run.id, options: options as TriggerOptions }
}

it('queues a run with its own organization’s, ahead of what the schedule started', async () => {
  const scheduled = await dispatched('scheduled')
  const manual = await dispatched('manual')

  expect(scheduled.options.concurrencyKey).toBe(scheduled.person.organizationId)
  expect(manual.options.concurrencyKey).toBe(manual.person.organizationId)
  expect(manual.options.priority).toBeGreaterThan(scheduled.options.priority ?? 0)
})

it('asks once for a run the sweep and its last worker both dispatch', async () => {
  const { runId } = await dispatched('manual')
  await dispatchRun(runId)

  const [first, second] = mockIdempotencyKeysCreate.mock.calls
  expect(first).toEqual([expect.any(String), { scope: 'global' }])
  expect(second).toEqual(first)
})
