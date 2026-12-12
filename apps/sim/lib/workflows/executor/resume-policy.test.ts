import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { describe, expect, it } from 'vitest'
import {
  classifyAutomaticResumeFailure,
  MAX_TRANSIENT_RESUME_ADMISSION_RETRIES,
  MAX_USAGE_LIMITED_RESUME_ADMISSION_RETRIES,
  resolveAutomaticResumeAdmissionFailure,
  resumerOf,
} from '@/lib/workflows/executor/resume-policy'

describe('automatic resume admission policy', () => {
  const now = new Date('2026-07-10T12:00:00.000Z')
  const HOUR_MS = 60 * 60 * 1000

  it('keeps retrying a short outage past the old three one-minute tries', () => {
    const decision = resolveAutomaticResumeAdmissionFailure({
      currentRetryCount: 3,
      failure: 'transient',
      now,
    })
    expect(decision.state).toBe('waiting')
    expect(decision.retryCount).toBe(4)
  })

  it('backs off a transient failure up to an hour and gives up after about three days', () => {
    let retryCount = 0
    let waitedMs = 0
    for (;;) {
      const decision = resolveAutomaticResumeAdmissionFailure({
        currentRetryCount: retryCount,
        failure: 'transient',
        now,
      })
      if (decision.state === 'intervention_required') break
      const delayMs = decision.retryAt.getTime() - now.getTime()
      expect(delayMs).toBeLessThanOrEqual(HOUR_MS)
      waitedMs += delayMs
      retryCount = decision.retryCount
    }
    expect(retryCount).toBe(MAX_TRANSIENT_RESUME_ADMISSION_RETRIES)
    expect(waitedMs).toBeGreaterThan(2 * 24 * HOUR_MS)
    expect(waitedMs).toBeLessThan(4 * 24 * HOUR_MS)
  })

  it('waits out a usage limit for longer than a billing period', () => {
    const decision = resolveAutomaticResumeAdmissionFailure({
      currentRetryCount: 32 * 24,
      failure: 'usage_limited',
      now,
    })
    expect(decision.state).toBe('waiting')
    expect(
      resolveAutomaticResumeAdmissionFailure({
        currentRetryCount: MAX_USAGE_LIMITED_RESUME_ADMISSION_RETRIES,
        failure: 'usage_limited',
        now,
      }).state
    ).toBe('intervention_required')
  })

  it('gives an outage its own budget after a long usage-limit wait', () => {
    const decision = resolveAutomaticResumeAdmissionFailure({
      currentRetryCount: 500,
      failure: 'transient',
      previousFailure: 'usage_limited',
      now,
    })
    expect(decision).toMatchObject({ state: 'waiting', retryCount: 1 })
  })

  it('requires intervention immediately for a permanent failure', () => {
    expect(
      resolveAutomaticResumeAdmissionFailure({
        currentRetryCount: 1,
        failure: 'permanent',
        now,
      })
    ).toEqual({
      state: 'intervention_required',
      retryCount: 1,
      retryAt: null,
    })
  })

  it('treats a usage-limit refusal as one that clears, and an unknown one as permanent', () => {
    expect(classifyAutomaticResumeFailure({ statusCode: 402, code: 'USAGE_LIMIT_EXCEEDED' })).toBe(
      'usage_limited'
    )
    expect(
      classifyAutomaticResumeFailure({
        statusCode: 402,
        code: 'EXECUTION_PAYER_HEADROOM_EXHAUSTED',
      })
    ).toBe('usage_limited')
    expect(classifyAutomaticResumeFailure({ statusCode: 402, retryable: true })).toBe('transient')
    expect(classifyAutomaticResumeFailure({ statusCode: 403, code: 'ACCOUNT_SUSPENDED' })).toBe(
      'permanent'
    )
  })
})

describe('who a resumed run acts as', () => {
  const base = { principal: createSessionPrincipal({ userId: 'starter' }) }

  it('keeps a member who resumed a branch that completed without pausing again', () => {
    expect(
      resumerOf(base, { subjectUserId: 'starter' }, [{ resumedBy: { subjectUserId: 'member' } }])
    ).toEqual({ resumedBy: { subjectUserId: 'member' } })
  })

  it('keeps a workspace key that resumed an earlier segment over the starter resuming now', () => {
    expect(
      resumerOf({ ...base, resumedBy: { subjectUserId: null } }, { subjectUserId: 'starter' }, [])
    ).toEqual({ resumedBy: { subjectUserId: null } })
  })

  it('runs as the starter when only the starter has resumed it', () => {
    expect(
      resumerOf(base, { subjectUserId: 'starter' }, [{ resumedBy: { subjectUserId: 'starter' } }])
    ).toEqual({ resumedBy: { subjectUserId: 'starter' } })
  })

  it('keeps the earlier resumer for a timer resume, which records none', () => {
    expect(
      resumerOf({ ...base, resumedBy: { subjectUserId: 'starter' } }, undefined, [{}])
    ).toEqual({ resumedBy: { subjectUserId: 'starter' } })
  })
})
