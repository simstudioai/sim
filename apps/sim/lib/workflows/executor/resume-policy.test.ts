import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { describe, expect, it } from 'vitest'
import {
  MAX_AUTOMATIC_RESUME_ADMISSION_RETRIES,
  resolveAutomaticResumeAdmissionFailure,
  resumerOf,
} from '@/lib/workflows/executor/resume-policy'

describe('automatic resume admission policy', () => {
  const now = new Date('2026-07-10T12:00:00.000Z')

  it('schedules an explicitly retryable failure below the finite cap', () => {
    expect(
      resolveAutomaticResumeAdmissionFailure({
        currentRetryCount: 0,
        retryable: true,
        now,
      })
    ).toEqual({
      state: 'waiting',
      retryCount: 1,
      retryAt: new Date('2026-07-10T12:01:00.000Z'),
    })
  })

  it('requires intervention when the retryable failure exhausts the cap', () => {
    expect(
      resolveAutomaticResumeAdmissionFailure({
        currentRetryCount: MAX_AUTOMATIC_RESUME_ADMISSION_RETRIES,
        retryable: true,
        now,
      })
    ).toEqual({
      state: 'intervention_required',
      retryCount: MAX_AUTOMATIC_RESUME_ADMISSION_RETRIES,
      retryAt: null,
    })
  })

  it('requires intervention immediately for permanent or unclassified failures', () => {
    expect(
      resolveAutomaticResumeAdmissionFailure({
        currentRetryCount: 1,
        retryable: false,
        now,
      })
    ).toEqual({
      state: 'intervention_required',
      retryCount: 1,
      retryAt: null,
    })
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
