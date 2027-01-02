import { describe, expect, it } from 'vitest'
import {
  type Baseline,
  compareToBaseline,
  type CurrentCounts,
  findViolations,
  nextBaseline,
  RULES,
} from './check-source-conventions'

describe('baseline ratchet', () => {
  const EMPTY = Object.fromEntries(RULES.map((rule) => [rule, {}])) as CurrentCounts
  const counts = (partial: Partial<CurrentCounts>): CurrentCounts => ({ ...EMPTY, ...partial })
  const BASELINE: Baseline = { ...EMPTY, 'relative-import': { 'a.ts': 2, 'b.ts': 1 } }

  it('fails a file whose count rises, or that gains its first hit', () => {
    const current = counts({ 'relative-import': { 'a.ts': 3, 'b.ts': 1, 'c.ts': 1 } })
    expect(compareToBaseline(BASELINE, current).raised).toEqual([
      { rule: 'relative-import', file: 'a.ts', count: 3, allowed: 2 },
      { rule: 'relative-import', file: 'c.ts', count: 1, allowed: 0 },
    ])
  })

  it('fails a count that dropped, so the fix is locked in', () => {
    const current = counts({ 'relative-import': { 'a.ts': 1 } })
    expect(compareToBaseline(BASELINE, current)).toEqual({
      raised: [],
      dropped: [
        { rule: 'relative-import', file: 'a.ts', count: 1, allowed: 2 },
        { rule: 'relative-import', file: 'b.ts', count: 0, allowed: 1 },
      ],
    })
  })

  it('passes when counts match the baseline exactly', () => {
    const current = counts({ 'relative-import': { 'a.ts': 2, 'b.ts': 1 } })
    expect(compareToBaseline(BASELINE, current)).toEqual({ raised: [], dropped: [] })
  })

  it('shrinks on update, dropping fixed files', () => {
    const result = nextBaseline(BASELINE, counts({ 'relative-import': { 'a.ts': 1 } }))
    expect(result).toEqual({ baseline: { ...EMPTY, 'relative-import': { 'a.ts': 1 } } })
  })

  it('keeps the order the baseline has on update, and drops a rule no module reports', () => {
    const before = {
      'native-title': {},
      'relative-import': { 'a.ts': 1 },
      'retired-rule': { 'x.ts': 1 },
    } as Baseline
    const result = nextBaseline(before, counts({ 'relative-import': { 'a.ts': 1 } }))
    if (!('baseline' in result)) throw new Error('expected a baseline')
    expect(Object.keys(result.baseline)).toEqual([
      'native-title',
      'relative-import',
      ...RULES.filter((rule) => rule !== 'native-title' && rule !== 'relative-import'),
    ])
  })

  it('refuses to raise a count on update, even while another file shrinks', () => {
    const result = nextBaseline(BASELINE, counts({ 'relative-import': { 'a.ts': 1, 'b.ts': 2 } }))
    expect(result).toEqual({
      errors: ['refused to raise relative-import b.ts: 2 (baseline 1); fix it instead'],
    })
  })

  it('admits an untracked rule once with --init-rule, and only that rule', () => {
    const { 'bare-route-handler': _untracked, ...untracked } = BASELINE
    const current = counts({
      'relative-import': { 'a.ts': 3 },
      'bare-route-handler': { 'route.ts': 2 },
    })
    expect(nextBaseline(untracked, current, ['bare-route-handler'])).toEqual({
      errors: ['refused to raise relative-import a.ts: 3 (baseline 2); fix it instead'],
    })
    const clean = counts({
      'relative-import': BASELINE['relative-import'],
      'bare-route-handler': { 'route.ts': 2 },
    })
    expect(nextBaseline(untracked, clean, ['bare-route-handler'])).toEqual({
      baseline: { ...BASELINE, 'bare-route-handler': { 'route.ts': 2 } },
    })
  })

  it('refuses --init-rule for a rule the baseline already tracks, even when its debt is zero', () => {
    const current = counts({ 'bare-route-handler': { 'route.ts': 1 } })
    expect(nextBaseline(BASELINE, current, ['bare-route-handler'])).toEqual({
      errors: [
        '--init-rule bare-route-handler: the baseline already tracks this rule, so its debt can only shrink. Fix the new hits instead.',
      ],
    })
  })

  it('refuses an untracked rule with hits unless --init-rule names it', () => {
    const { 'static-inline-style': _untracked, ...untracked } = BASELINE
    const current = counts({
      'relative-import': BASELINE['relative-import'],
      'static-inline-style': { 'a.tsx': 1 },
    })
    expect(nextBaseline(untracked, current)).toEqual({
      errors: [
        'static-inline-style is not in the baseline. Admit its existing hits once with --update --init-rule static-inline-style.',
      ],
    })
  })

  it('admits several untracked rules at once when --init-rule is repeated', () => {
    const { 'bare-route-handler': _a, 'static-inline-style': _b, ...untracked } = BASELINE
    const current = counts({
      'relative-import': BASELINE['relative-import'],
      'bare-route-handler': { 'route.ts': 2 },
      'static-inline-style': { 'a.tsx': 1 },
    })
    expect(nextBaseline(untracked, current, ['bare-route-handler', 'static-inline-style'])).toEqual(
      {
        baseline: {
          ...BASELINE,
          'bare-route-handler': { 'route.ts': 2 },
          'static-inline-style': { 'a.tsx': 1 },
        },
      }
    )
  })

  it('rejects an --init-rule that names no rule, listing the rules it knows', () => {
    const result = nextBaseline(BASELINE, EMPTY, ['no-such-rule'])
    expect(result).toEqual({
      errors: [expect.stringMatching(/^--init-rule no-such-rule: not a rule in this script \(/)],
    })
    const [error] = 'errors' in result ? result.errors : []
    for (const rule of Object.keys(EMPTY)) expect(error).toContain(rule)
  })
})

describe('parsing', () => {
  const FILE = 'apps/sim/app/workspace/[workspaceId]/files/row.tsx'

  it('fails a file Babel only parsed by recovering from a syntax error, not a partial scan', () => {
    const mismatched = "const a = <div className='gap-[8px]'>{x}</span>"
    expect(() => findViolations(FILE, mismatched)).toThrow(/cannot parse/)
  })

  it('reads a file whose only errors leave the whole tree: a redeclared name, a top-level return', () => {
    const source = "const a = 'gap-[8px]'\nconst a = 'w-[354px]'\nreturn a"
    expect(
      findViolations(FILE, source).filter(({ rule }) => rule === 'arbitrary-spacing')
    ).toHaveLength(2)
  })
})
