import { describe, expect, it } from 'vitest'
import { auditContrast, BLOCKS, measurePairs, type PaletteSheets } from './check-token-contrast'

/** globals.css and code.css, each palette block in its own sheet holding `declarations[name]`. */
function css(declarations: Record<string, string>): PaletteSheets {
  const sheet = (inCode: boolean) =>
    BLOCKS.filter(({ file }) => Boolean(file) === inCode)
      .map(
        ({ name, selector }) =>
          `${selector.split(', ').join(',\n')} {\n  /* ${name} */\n${declarations[name] ?? ''}\n}`
      )
      .join('\n')
  return { globals: sheet(false), code: sheet(true) }
}

const pair = (blocks: string[], text: string, on: string[], min = 4.5) => ({
  blocks,
  text,
  on,
  min,
})

describe('check-token-contrast', () => {
  it('flags a canvas ink below 4.5:1, reading surfaces the canvas inherits from the app block', () => {
    const source = css({
      'app light': '  --bg: #ffffff;\n  --surface-2: #ffffff;',
      'canvas light': '  --text-muted: #7a7a7a;\n  --text-subtle: var(--text-muted);',
    })
    const pairs = [
      pair(['canvas light'], 'text-muted', ['surface-2']),
      pair(['canvas light'], 'text-subtle', ['bg']),
    ]
    expect(
      auditContrast(measurePairs(source, pairs), new Set()).failing.map(({ key }) => key)
    ).toEqual(['canvas light: --text-muted on --surface-2', 'canvas light: --text-subtle on --bg'])
  })

  it("reads a code ink from code.css and measures it on a surface it inherits from the app's palette", () => {
    const source = css({
      'app dark': '  --bg: #141414;\n  --surface-code: #1f1f1f;',
      'code dark': '  --code-comment: #5c5c5c;',
    })
    expect(
      auditContrast(
        measurePairs(source, [pair(['code dark'], 'code-comment', ['surface-code'])]),
        new Set()
      ).failing.map(({ key }) => key)
    ).toEqual(['code dark: --code-comment on --surface-code'])
  })

  it('resolves an alias the formatter split across lines', () => {
    const source = css({
      'app light':
        '  --bg: #ffffff;\n  --surface-5: #ededed;\n  --surface-tint: var(\n    --surface-5\n  );\n  --text-muted: #6b6b6b;',
    })
    const [onTint] = measurePairs(source, [pair(['app light'], 'text-muted', ['surface-tint'])])
    expect(onTint.ratio).toBeCloseTo(4.55)
  })

  it('composites a translucent surface over the page before measuring', () => {
    const source = css({
      'app light': '  --bg: #ffffff;\n  --surface-hover: #0000000f;\n  --text-muted: #767676;',
    })
    const [onPage, onHover] = measurePairs(source, [
      pair(['app light'], 'text-muted', ['bg', 'surface-hover']),
    ])
    expect(onPage.ratio).toBeGreaterThanOrEqual(4.5)
    expect(onHover.ratio).toBeLessThan(4.5)
  })

  it('composites a translucent ink over the surface it is measured on, not over the page', () => {
    const source = css({
      'app light': '  --bg: #ffffff;\n  --surface-2: #000000;\n  --focus-ring: #00000080;',
    })
    const [onPage, onSurface] = measurePairs(source, [
      pair(['app light'], 'focus-ring', ['bg', 'surface-2'], 3),
    ])
    expect(onPage.ratio).toBeGreaterThanOrEqual(3)
    expect(onSurface.ratio).toBeCloseTo(1)
  })

  it('holds a mark to 3:1, not 4.5:1', () => {
    const source = css({ 'app dark': '  --bg: #141414;\n  --switch-unchecked: #787878;' })
    const measured = measurePairs(source, [pair(['app dark'], 'switch-unchecked', ['bg'], 3)])
    expect(auditContrast(measured, new Set()).failing).toEqual([])
  })

  it('refuses an undeclared token or a value it cannot read, so no pair passes unmeasured', () => {
    const source = css({
      'app light': '  --bg: #ffffff;\n  --text-muted: color-mix(in srgb, #000 50%, transparent);',
    })
    expect(() => measurePairs(source, [pair(['app light'], 'text-primary', ['bg'])])).toThrow(
      /--text-primary is not declared/
    )
    expect(() => measurePairs(source, [pair(['app light'], 'text-muted', ['bg'])])).toThrow(
      /not a colour/
    )
  })

  it('reports a known failure that now passes, so the list only shrinks', () => {
    const source = css({ 'app light': '  --bg: #ffffff;\n  --text-muted: #666666;' })
    const measured = measurePairs(source, [pair(['app light'], 'text-muted', ['bg'])])
    expect(auditContrast(measured, new Set(['app light: --text-muted on --bg']))).toEqual({
      failing: [],
      fixed: ['app light: --text-muted on --bg'],
    })
  })
})
