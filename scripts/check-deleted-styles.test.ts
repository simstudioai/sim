import { describe, expect, it } from 'vitest'
import { auditFile, findUnreadTokens } from './check-deleted-styles'

const APP = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'
const CANVAS = 'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/workflow.tsx'

function messages(file: string, source: string) {
  return auditFile(file, source).map(({ line, message }) => `${line} ${message.split(':')[0]}`)
}

describe('check-deleted-styles', () => {
  it('flags a deleted class behind variants, which Tailwind silently drops', () => {
    const source = "const a = 'md:text-base text-small'\nconst b = 'hover:!shadow-card'"
    expect(messages(APP, source)).toEqual([
      '1 deleted-class `text-base`',
      '1 deleted-class `text-small`',
      '2 deleted-class `shadow-card`',
    ])
  })

  it('flags a colour utility over a deleted --color-* token, which Tailwind never generates', () => {
    const source =
      "const a = 'hover:bg-muted/50 text-muted-foreground'\nconst b = 'border-input ring-ring'"
    expect(messages(APP, source)).toEqual([
      '1 deleted-class `bg-muted/50`',
      '1 deleted-class `text-muted-foreground`',
      '2 deleted-class `border-input`',
      '2 deleted-class `ring-ring`',
    ])
    const sided = "const c = 'border-b-border ring-offset-background bg-muted/[0.5] caret-primary!'"
    expect(messages(APP, sided)).toEqual([
      '1 deleted-class `border-b-border`',
      '1 deleted-class `ring-offset-background`',
      '1 deleted-class `bg-muted/[0.5]`',
      '1 deleted-class `caret-primary`',
    ])
  })

  it('leaves colour utilities over defined tokens and arbitrary values alone', () => {
    const source =
      "const a = 'bg-gray-50 text-white bg-muted-tint text-[var(--text-primary)] text-primary-x'"
    expect(messages(APP, source)).toEqual([])
    expect(messages(APP, '/** Runs the real text-input rules. */')).toEqual([])
  })

  it('leaves the current scale and longer class names alone', () => {
    const source = "const a = 'text-sm text-control text-base-foo text-smaller font-medium'"
    expect(messages(APP, source)).toEqual([])
  })

  it('flags a read of a deleted token in either spelling, unless the file declares it', () => {
    expect(messages(APP, "const a = 'bg-[var(--muted-foreground)] text-(--foreground)'")).toEqual([
      '1 deleted-token `--muted-foreground`',
      '1 deleted-token `--foreground`',
    ])
    const declared = '.x { --text-small: 13px; font-size: var(--text-small) }'
    expect(messages('apps/sim/app/x.css', declared)).toEqual([])
    expect(messages(APP, "spawn(['--input', file])")).toEqual([])
  })

  it('flags a canvas-palette token outside the canvas only', () => {
    const source = "const a = 'text-[var(--text-secondary)]'"
    expect(messages(APP, source)).toEqual(['1 canvas-token `--text-secondary` outside the canvas'])
    expect(messages(CANVAS, source)).toEqual([])
  })

  it('flags a declared token nothing reads, in light and dark alike, and skips @theme', () => {
    const css = [
      ':root {',
      '  --bg: #fff;',
      '  /* --commented: 1px; */',
      '  --unused: 1px;',
      '}',
      '.dark { --unused: 2px; --bg: #000 }',
      '@theme inline {',
      '  --color-surface: var(--bg);',
      '  --text-xs--line-height: 16px;',
      '}',
      '.x { --local: 1; width: var(--local) }',
    ].join('\n')
    const unread = (sources: string[]) =>
      findUnreadTokens(
        [{ file: 'apps/sim/app/_styles/globals.css', source: css }],
        [css, ...sources].map((source) => ({ source }))
      ).map(({ line, message }) => `${line} ${message.split(':')[0]}`)
    expect(unread([])).toEqual(['4 unread-token `--unused`', '6 unread-token `--unused`'])
    expect(unread(["const a = 'w-(--unused)'"])).toEqual([])
    expect(unread(["el.style.getPropertyValue('--unused')"])).toEqual([])
    // Setting it is not reading it.
    expect(unread(["el.style.setProperty('--unused', '1px')"])).toHaveLength(2)
  })
})
