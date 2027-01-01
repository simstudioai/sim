import { describe, expect, it } from 'vitest'
import { hits, lines } from './testing'

describe('clipboard-direct', () => {
  it('flags navigator.clipboard writes in apps/sim', () => {
    const source = [
      'await navigator.clipboard.writeText(id)',
      'void navigator.clipboard.write([item])',
      'await navigator.clipboard?.writeText(id)',
    ].join('\n')
    expect(lines('apps/sim/components/ui/copy.tsx', source, 'clipboard-direct')).toEqual([1, 2, 3])
  })

  it('reads an optional navigator on its own', () => {
    const source = 'await navigator?.clipboard.writeText(id)'
    expect(lines('apps/sim/components/ui/copy.tsx', source, 'clipboard-direct')).toEqual([1])
  })

  it('leaves reads, the emcn helper, scripts and tests alone', () => {
    const write = 'await navigator.clipboard.writeText(id)'
    expect(
      hits(
        'apps/sim/components/ui/paste.tsx',
        'await navigator.clipboard.readText()',
        'clipboard-direct'
      )
    ).toEqual([])
    expect(
      hits('packages/emcn/src/hooks/use-copy-to-clipboard.ts', write, 'clipboard-direct')
    ).toEqual([])
    expect(hits('apps/sim/scripts/test-people-e2e.ts', write, 'clipboard-direct')).toEqual([])
    expect(hits('apps/sim/components/ui/copy.test.tsx', write, 'clipboard-direct')).toEqual([])
  })
})

describe('native-dialog', () => {
  const COMPONENT = 'apps/sim/components/ui/delete.tsx'

  it('flags the browser dialogs, through window or bare', () => {
    const source = [
      "if (window.confirm('Delete?')) remove()",
      "globalThis.alert('Saved')",
      "const name = prompt('Name')",
      "alert('Done')",
    ].join('\n')
    expect(hits(COMPONENT, source, 'native-dialog')).toEqual([
      'window.confirm',
      'globalThis.alert',
      'prompt',
      'alert',
    ])
    expect(hits('apps/sim/hooks/use-delete.ts', "window.confirm('x')", 'native-dialog')).toEqual([
      'window.confirm',
    ])
  })

  it('leaves a local binding named like one, scripts and tests alone', () => {
    const source = [
      'const { mutate: confirm } = useConfirmSetup()',
      'confirm({ id })',
      'function run(prompt: string) { return prompt.trim() }',
    ].join('\n')
    expect(hits(COMPONENT, source, 'native-dialog')).toEqual([])
    expect(hits('apps/sim/scripts/seed.ts', "confirm('Seed?')", 'native-dialog')).toEqual([])
    expect(hits('apps/sim/components/ui/delete.test.tsx', "alert('x')", 'native-dialog')).toEqual(
      []
    )
  })
})

describe('blob-download', () => {
  const HOOK = 'apps/sim/app/workspace/[workspaceId]/w/hooks/use-export-workflow.ts'

  it('flags an anchor or JSX download of an object URL', () => {
    const source = [
      'const url = URL.createObjectURL(blob)',
      "const a = document.createElement('a')",
      'a.href = url',
      'a.download = filename',
      'const link = <a href={url} download={name}>Save</a>',
    ].join('\n')
    expect(lines(`${HOOK}x`, source, 'blob-download')).toEqual([4, 5])
  })

  it('leaves previews, signed-URL downloads, the helper and tests alone', () => {
    const preview = 'const src = URL.createObjectURL(file)\nconst img = <img src={src} />'
    expect(hits(`${HOOK}x`, preview, 'blob-download')).toEqual([])
    const signed =
      "// not a URL.createObjectURL download\nconst a = document.createElement('a')\na.download = name"
    expect(hits(HOOK, signed, 'blob-download')).toEqual([])
    const saved = 'const url = URL.createObjectURL(blob)\nanchor.download = fileName'
    expect(hits('apps/sim/lib/uploads/client/download.ts', saved, 'blob-download')).toEqual([])
    expect(hits('apps/sim/lib/x/export.test.ts', saved, 'blob-download')).toEqual([])
  })
})

describe('find-highlight', () => {
  it('flags registering a CSS highlight outside the find bar', () => {
    const source = "CSS.highlights.set('chat-find', matches)"
    expect(
      lines(
        'apps/sim/app/workspace/[workspaceId]/home/components/chat/use-find.ts',
        source,
        'find-highlight'
      )
    ).toEqual([1])
  })

  it('leaves the find bar, reads and deletes, and tests alone', () => {
    const set = "CSS.highlights.set('document-find', all)"
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/components/find-bar/text-ranges.ts',
        set,
        'find-highlight'
      )
    ).toEqual([])
    const other = "CSS.highlights.get('chat-find')\nCSS.highlights.delete('chat-find')"
    expect(hits('apps/sim/components/ui/find.ts', other, 'find-highlight')).toEqual([])
    expect(hits('apps/sim/components/ui/find.test.ts', set, 'find-highlight')).toEqual([])
  })
})
