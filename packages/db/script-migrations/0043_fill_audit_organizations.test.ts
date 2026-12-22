import { fillAuditOrganizations } from '@sim/db/script-migrations/0043_fill_audit_organizations'
import type { Sql } from 'postgres'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const deadlock = () => Object.assign(new Error('deadlock detected'), { code: '40P01' })
const BATCH = { read: 2, updated: 1, writtenAt: '2026-01-01 00:00:00', id: 'entry-2' }

/** A deploy fails when this migration throws, and a deadlock with a user's deletion is not a fault. */
describe('filling audit organizations when a batch deadlocks', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs the batch again from the same entry and carries on', async () => {
    const sql = vi
      .fn()
      .mockResolvedValueOnce([{ storedFrom: null }])
      .mockRejectedValueOnce(deadlock())
      .mockResolvedValueOnce([BATCH])
      .mockResolvedValueOnce([])
    const filled = fillAuditOrganizations(sql as unknown as Sql)
    await vi.runAllTimersAsync()
    expect(await filled).toEqual({ read: 2, updated: 1 })
    expect(sql.mock.calls[2]).toEqual(sql.mock.calls[1])
  })

  it('gives up after a bounded number of deadlocks in a row', async () => {
    const sql = vi.fn().mockImplementation(async () => {
      throw deadlock()
    })
    const failed = expect(fillAuditOrganizations(sql as unknown as Sql)).rejects.toThrow(
      'deadlock detected'
    )
    await vi.runAllTimersAsync()
    await failed
    expect(sql).toHaveBeenCalledTimes(5)
  })

  it('does not retry any other failure', async () => {
    const sql = vi.fn().mockRejectedValue(Object.assign(new Error('no'), { code: '42703' }))
    await expect(fillAuditOrganizations(sql as unknown as Sql)).rejects.toThrow('no')
    expect(sql).toHaveBeenCalledTimes(1)
  })
})
