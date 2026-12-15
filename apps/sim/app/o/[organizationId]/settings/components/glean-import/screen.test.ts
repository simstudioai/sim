import { describe, expect, it } from 'vitest'
import type { GleanImport, GleanImportRun } from '@/lib/api/contracts/glean-import'
import { gleanImportScreen } from '@/app/o/[organizationId]/settings/components/glean-import/screen'

const NOW = new Date('2026-06-01T00:00:00Z')

function run(changes: Partial<GleanImportRun>): GleanImportRun {
  return {
    id: 'run',
    trigger: 'preview',
    status: 'completed',
    sections: [],
    error: null,
    createdAt: '2026-05-31T00:00:00Z',
    startedAt: null,
    completedAt: null,
    ...changes,
  }
}

function screenOf(changes: Partial<GleanImport>) {
  return gleanImportScreen(
    {
      available: true,
      shutoffAt: '2026-12-31T00:00:00Z',
      paused: false,
      connection: 'connected',
      kinds: [],
      keepImporting: true,
      hasPersonalWorkspace: true,
      latestRun: null,
      firstImportedAt: null,
      ...changes,
    },
    NOW
  )
}

describe('which screen a person’s import calls for', () => {
  it('keeps the report through anything that happens after an import', () => {
    const firstImportedAt = '2026-05-01T00:00:00Z'
    const going = run({ trigger: 'preview', status: 'running' })
    expect(screenOf({ firstImportedAt, latestRun: going })).toBe('report')
    expect(screenOf({ firstImportedAt, connection: 'not_signed_in' })).toBe('report')
    expect(screenOf({ firstImportedAt, available: false })).toBe('report')
    expect(screenOf({ firstImportedAt, shutoffAt: '2026-05-20T00:00:00Z' })).toBe('report')
  })

  it('leaves someone whose first import brought nothing a way to start again', () => {
    const failed = run({ trigger: 'manual', status: 'failed', error: 'glean_unavailable' })
    expect(screenOf({ latestRun: failed })).toBe('choose')
  })

  it('does not offer a choice from a preview that listed nothing', () => {
    expect(screenOf({ latestRun: run({ status: 'failed', error: 'stalled' }) })).toBe('start')
  })

  it('keeps the screen of a run an admin has paused', () => {
    expect(screenOf({ latestRun: run({ status: 'paused' }), paused: true })).toBe('scanning')
    const paused = run({ trigger: 'manual', status: 'paused' })
    expect(screenOf({ latestRun: paused, paused: true })).toBe('importing')
  })

  it('asks for the sign-in again before an old preview can be chosen from', () => {
    expect(screenOf({ connection: 'needs_reauth', latestRun: run({}) })).toBe('connect')
  })
})
