import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { citationResolves, findCitations, moduleMentions } from './check-guidance-refs'

const DOC = [
  '# Styling Rules',
  '## Tailwind',
  '1. **No inline styles**: use classes.',
  '2. **Tokens first**: steps.',
  '## States',
  'Hover tints.',
  '### Reference kinds: secrets and credentials',
  '- **Read-only**: a disabled control.',
  '| Missing item | Shows |',
  '| Load failure (a read that errored) | Shows |',
  '```',
  '## Fenced',
  '```',
].join('\n')

describe('section citations', () => {
  it('reads plain, arrowed, backticked, numbered and escaped citations', () => {
    expect(
      findCitations(
        'See `sim-styling.md` → "States", .claude/rules/sim-styling.md "Tailwind" 3 and CLAUDE.md "Logging".'
      )
    ).toEqual([
      { doc: 'sim-styling.md', heading: 'States' },
      { doc: '.claude/rules/sim-styling.md', heading: 'Tailwind', item: 3 },
      { doc: 'CLAUDE.md', heading: 'Logging' },
    ])
    expect(findCitations('(.claude/rules/emcn-components.md \\"Chip\\")')).toEqual([
      { doc: '.claude/rules/emcn-components.md', heading: 'Chip' },
    ])
  })

  it('resolves headings, line lead-ins, table rows and subtitled headings by title', () => {
    for (const heading of [
      'States',
      'Read-only',
      'No inline styles',
      'Missing item',
      'Reference kinds',
      'Load failure',
    ]) {
      expect(citationResolves(DOC, heading)).toBe(true)
    }
  })

  it('refuses a missing or fenced heading, a partial title, and a missing item number', () => {
    expect(citationResolves(DOC, 'Text Scale')).toBe(false)
    expect(citationResolves(DOC, 'Fenced')).toBe(false)
    expect(citationResolves(DOC, 'Reference')).toBe(false)
    expect(citationResolves(DOC, 'Load')).toBe(false)
    expect(citationResolves(DOC, 'Tailwind', 2)).toBe(true)
    expect(citationResolves(DOC, 'Tailwind', 3)).toBe(false)
    // An item under the next section does not count for this one.
    expect(citationResolves(`${DOC}\n## Later\n3. x`, 'Tailwind', 3)).toBe(false)
  })
})

describe('names placed in a module', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'guidance-refs-'))
  mkdirSync(path.join(dir, 'components'))
  writeFileSync(
    path.join(dir, 'index.ts'),
    "export * from './components'\nexport * from './index'\n"
  )
  writeFileSync(path.join(dir, 'components/index.ts'), "export * from './chip'\n")
  writeFileSync(path.join(dir, 'components/chip.tsx'), 'export const CHIP_CLASSES = {}\n')

  it('finds a name through a chain of export * barrels, and stops at a cycle', () => {
    expect(moduleMentions(path.join(dir, 'index.ts'), 'CHIP_CLASSES')).toBe(true)
  })

  it('refuses a name the module and its barrels never mention, or only as part of a word', () => {
    expect(moduleMentions(path.join(dir, 'index.ts'), 'RESOURCE_HEADER_CLASSES')).toBe(false)
    expect(moduleMentions(path.join(dir, 'index.ts'), 'CHIP')).toBe(false)
  })
})
