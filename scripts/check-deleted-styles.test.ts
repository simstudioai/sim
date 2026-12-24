import { describe, expect, it } from 'vitest'
import { auditFile } from './check-deleted-styles'

const APP = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'
const CANVAS =
  'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/workflow-block/block.tsx'

function messages(file: string, source: string) {
  return auditFile(file, source).map(({ line, message }) => `${line} ${message.split(':')[0]}`)
}

describe('check-deleted-styles', () => {
  it('flags a deleted class behind variants, which Tailwind silently drops', () => {
    const source = "const a = 'md:text-base text-small'\nconst b = 'hover:!font-[500]'"
    expect(messages(APP, source)).toEqual([
      '1 deleted-class `text-base`',
      '1 deleted-class `text-small`',
      '2 deleted-class `font-[500]`',
    ])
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
})
