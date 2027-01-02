import { describe, expect, it } from 'vitest'
import { findShortcutDrift, registryShortcuts } from './check-docs-shortcuts'

const page = (navigation: string, extra = '') =>
  `## Workspace navigation\n\n| Shortcut | Action |\n| --- | --- |\n${navigation}\n\n` +
  '## Workflow builder\n\n### Keyboard actions\n\n| Shortcut | Action |\n| --- | --- |\n' +
  '| `Mod` + `Enter` | Run |\n\n### Canvas\n\n| Shortcut | Action |\n| --- | --- |\n' +
  `| \`Mod\` + \`Z\` | Undo |\n${extra}`

describe('registry shortcuts', () => {
  it('reads only COMMAND_DEFINITIONS and fails when it is gone', () => {
    expect(
      registryShortcuts(
        "const OTHER = { a: { shortcut: 'Mod+X' } }\n" +
          "const COMMAND_DEFINITIONS: Record<CommandId, CommandDefinition> = {\n  'open-search': {\n    shortcut: 'Mod+K',\n  },\n  'add-workflow': { shortcut: 'Mod+Shift+P' },\n}\n" +
          "const AFTER = { shortcut: 'Mod+Y' }"
      )
    ).toEqual(['Mod+K', 'Mod+Shift+P'])
    expect(() => registryShortcuts("const OTHER = { shortcut: 'Mod+K' }")).toThrow(
      'COMMAND_DEFINITIONS'
    )
  })
})

describe('keyboard shortcuts page', () => {
  it('flags a registry shortcut with no row, a row the registry lacks, and an unlisted section', () => {
    expect(
      findShortcutDrift(
        page('| `Mod` + `K` | Search |\n| `Mod` + `J` | Old |', '\n## Extras\n\n| `F1` | Help |'),
        ['Mod+K', 'Mod+Shift+P', 'Mod+Enter']
      )
    ).toEqual([
      '`Mod` + `Shift` + `P` is a global command with no row in Workspace navigation or Workflow builder > Keyboard actions',
      'Workspace navigation: `Mod` + `J` is not a global command',
      'Extras is in neither section list',
    ])
  })

  it('accepts local keys under a local section, at any depth', () => {
    expect(
      findShortcutDrift(
        page('| `Mod` + `K` | Search |', '\n## Tables\n\n### Find\n\n| `Mod` + `F` | Find |'),
        ['Mod+K', 'Mod+Enter']
      )
    ).toEqual([])
  })
})
