import { describe, expect, it } from 'vitest'
import type { GleanImport, GleanImportRun } from '@/lib/api/contracts/glean-import'
import {
  blockedReason,
  gleanImportScreen,
  isSignInRefused,
  sectionsOf,
} from '@/app/o/[organizationId]/settings/components/glean-import/screen'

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

const NOTHING: GleanImportRun['sections'][number] = {
  section: 'artifact',
  found: 0,
  selected: 0,
  imported: 0,
  skipped: 0,
  waiting: 0,
  failed: 0,
  notImportable: 0,
}

function importOf(changes: Partial<GleanImport>): GleanImport {
  return {
    enabled: true,
    syncIntervalMinutes: 1440,
    connection: 'connected',
    kinds: [],
    keepImporting: true,
    personalWorkspaceId: 'workspace',
    personalWorkspacesEnabled: true,
    latestRun: null,
    firstImportedAt: null,
    ...changes,
  }
}

const screenOf = (changes: Partial<GleanImport>) => gleanImportScreen(importOf(changes))

describe('which screen a person’s import calls for', () => {
  it('keeps the report through anything that happens after an import', () => {
    const firstImportedAt = '2026-05-01T00:00:00Z'
    const going = run({ trigger: 'preview', status: 'running' })
    expect(screenOf({ firstImportedAt, latestRun: going })).toBe('report')
    expect(screenOf({ firstImportedAt, connection: 'not_signed_in' })).toBe('report')
    expect(screenOf({ firstImportedAt, enabled: false })).toBe('report')
  })

  it('leaves someone whose first import brought nothing a way to start again', () => {
    const failed = run({ trigger: 'manual', status: 'failed', error: 'glean_unavailable' })
    expect(screenOf({ latestRun: failed })).toBe('choose')
  })

  it('does not offer a choice from a preview that listed nothing', () => {
    expect(screenOf({ latestRun: run({ status: 'failed', error: 'stalled' }) })).toBe('start')
    const silent = run({ status: 'failed', error: 'glean_unavailable' })
    expect(screenOf({ latestRun: silent })).toBe('start')
    const partial = { ...silent, sections: [{ ...NOTHING, found: 3 }] }
    expect(screenOf({ latestRun: partial })).toBe('choose')
  })

  it('says so when Glean refuses a sign-in that Sim still has as good', () => {
    const refused = run({ status: 'failed', error: 'needs_reauth' })
    expect(isSignInRefused(importOf({ latestRun: refused }))).toBe(true)
    expect(isSignInRefused(importOf({ latestRun: run({}) }))).toBe(false)
  })

  it('keeps the screen of a run that stopped when imports were turned off', () => {
    expect(screenOf({ latestRun: run({ status: 'paused' }), enabled: false })).toBe('scanning')
    const paused = run({ trigger: 'manual', status: 'paused' })
    expect(screenOf({ latestRun: paused, enabled: false })).toBe('importing')
  })

  it('offers nothing to start while imports are off, whatever was chosen before', () => {
    expect(screenOf({ enabled: false, latestRun: run({}) })).toBe('off')
    expect(screenOf({ enabled: false, connection: 'not_signed_in' })).toBe('off')
  })

  it('asks for the sign-in again before an old preview can be chosen from', () => {
    expect(screenOf({ connection: 'needs_reauth', latestRun: run({}) })).toBe('connect')
  })
})

describe('which types a person is shown', () => {
  const shown = (kinds: GleanImport['kinds']) => sectionsOf({ kinds })
  const unreadable = { readable: false, reason: 'Glean refused it' }

  it('leaves out a type the organization has turned off, but not one Glean refuses', () => {
    expect(shown([{ kind: 'artifact', readable: true, reason: null }])).toEqual([
      'artifact',
      'shared_artifact',
    ])
    expect(shown([{ kind: 'meeting', ...unreadable }])).toEqual(['meeting'])
  })
})

describe.each(['artifact', 'shared_artifact', 'agent', 'shared_agent', 'chat', 'project'] as const)(
  'why %s cannot come over',
  (section) => {
    const reason = (changes: Partial<GleanImport>) => blockedReason(importOf(changes), section)

    it('promises a workspace only where one is coming', () => {
      const none = { personalWorkspaceId: null }
      expect(reason({ ...none, personalWorkspacesEnabled: true })).toContain('not ready yet')
      expect(reason({ ...none, personalWorkspacesEnabled: false })).toContain('turned off')
      expect(reason({ personalWorkspacesEnabled: false })).toBeNull()
    })
  }
)
