import { describe, expect, it } from 'vitest'
import { findViolations } from '../check-source-conventions'
import { hits, lines } from './testing'

describe('text-size-literal', () => {
  const FILE = 'apps/sim/app/workspace/page.tsx'

  it('flags a size the text scale names, alone or behind variants and important', () => {
    const source = [
      "const a = <p className='text-[13px] text-[var(--text-muted)]' />",
      "const b = <p className='md:text-[14px] !text-[10px]' />",
      "const c = cn('font-medium', 'text-[12px]')",
      "const d = cn('text-[13.0px]')",
    ].join('\n')
    expect(hits(FILE, source, 'text-size-literal')).toEqual([
      'text-[13px] → text-control',
      'text-[14px] → text-sm',
      'text-[10px] → text-micro',
      'text-[12px] → text-caption',
      'text-[13.0px] → text-control',
    ])
  })

  it('reports the line inside a multi-line template literal', () => {
    const source = ['const classes = `', '  flex', '  text-[16px]', '`'].join('\n')
    expect(lines(FILE, source, 'text-size-literal')).toEqual([3])
  })

  it('skips sizes the scale has no token for, colors, variables and comments', () => {
    const source = [
      "const a = <h1 className='text-[32px] text-[13.5px] text-[#fff] text-[var(--x)] max-text-[13px]' />",
      '// Replace text-[13px] with text-control',
      '/* text-[14px] */',
    ].join('\n')
    expect(hits(FILE, source, 'text-size-literal')).toEqual([])
  })
})

describe('static-inline-style', () => {
  const FILE = 'apps/sim/app/workspace/page.tsx'
  const jsx = (...elements: string[]) => `const view = (\n<>\n${elements.join('\n')}\n</>\n)`

  it('flags a style object whose every value is a static literal, however it is spaced or cast', () => {
    const source = jsx(
      "<div style={{ display: 'none' }} />",
      '<col style={{ width: 140, marginTop: -1 }} />',
      '<div style={{ position: `absolute` }} />',
      "<div style={ { display: 'none' } } />",
      "<div style = {{ display: 'none' } as CSSProperties} />",
      "<div style={{ display: 'none' as const, opacity: 0 satisfies number }} />"
    )
    expect(hits(FILE, source, 'static-inline-style')).toHaveLength(6)
  })

  it('allows dynamic values, CSS variables, custom properties, spreads and computed keys', () => {
    const source = jsx(
      '<div style={{ width }} />',
      '<div style={{ width: size, display: "flex" }} />',
      "<div style={{ width: 'var(--sidebar-width)' }} />",
      "<div style={{ '--cta-size': '12px' }} />",
      '<div style={{ ...base }} />',
      "<div style={{ [key]: 'red' }} />",
      `<div style={{ left: \`\${x}px\` }} />`,
      '<div style={STYLE} />'
    )
    expect(hits(FILE, source, 'static-inline-style')).toEqual([])
  })

  it('does not exempt a file that only mentions a renderer in a comment', () => {
    const source =
      "// rendered like `from 'next/og'`\nconst a = <div style={{ display: 'none' }} />"
    expect(hits(FILE, source, 'static-inline-style')).toHaveLength(1)
  })

  it('skips files rendered without the Tailwind stylesheet', () => {
    const email =
      "import { Text } from '@react-email/components'\nconst a = <Text style={{ margin: 0 }} />"
    const og =
      "import { ImageResponse } from 'next/og'\nconst a = <div style={{ display: 'flex' }} />"
    expect(hits('apps/sim/components/emails/a.tsx', email, 'static-inline-style')).toEqual([])
    expect(hits('apps/sim/app/opengraph-image.tsx', og, 'static-inline-style')).toEqual([])
  })
})

describe('raw-colour', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags raw colours in arbitrary values and stock palette classes, behind variants too', () => {
    const source = [
      "const a = 'flex bg-[#fafafa] p-2'",
      "const b = 'hover:text-[rgb(0,0,0)]'",
      "const c = 'shadow-[inset_0_0_0_1px_#C3C3C3]'",
      "const d = '[&_svg]:fill-[#000] [color:#fff]'",
      "const e = cn('ring-2 ring-blue-500/50', active && 'md:text-gray-500!')",
    ].join('\n')
    expect(hits(COMPONENT, source, 'raw-colour')).toEqual([
      'bg-[#fafafa]',
      'hover:text-[rgb(0,0,0)]',
      'shadow-[inset_0_0_0_1px_#C3C3C3]',
      '[&_svg]:fill-[#000]',
      '[color:#fff]',
      'ring-blue-500/50',
      'md:text-gray-500!',
    ])
  })

  it('reads a file whose only raw colour is a bare arbitrary property', () => {
    expect(hits(COMPONENT, "const a = '[--x:#fff]'", 'raw-colour')).toEqual(['[--x:#fff]'])
  })

  it('leaves tokens, black and white, ids and non-UI modules alone', () => {
    const source = [
      "const a = 'bg-[var(--surface-tint)] text-[var(--text-muted)] bg-black/50 text-white'",
      "const b = 'grid-cols-[1fr_auto] w-[300px]'",
      "const href = '#section-2'",
      "const brand = '#33C482'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'raw-colour')).toEqual([])
    expect(hits('apps/sim/lib/x/colours.ts', "const a = 'bg-[#fff]'", 'raw-colour')).toEqual([])
  })

  it("reads emcn's own source, where a component's colour reaches every surface", () => {
    expect(
      hits('packages/emcn/src/components/badge/badge.tsx', "const a = 'bg-[#fff]'", 'raw-colour')
    ).toEqual(['bg-[#fff]'])
  })
})

describe('inline-link', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/logs/logs.tsx'

  it('flags a hand-written underline at rest or on hover', () => {
    const source = [
      "const a = <a className='text-[var(--brand-blue)] underline underline-offset-2' />",
      "const b = cn('text-sm', 'hover-hover:underline')",
      "const c = 'hover:underline group-hover/row:underline'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'inline-link')).toEqual([
      'underline',
      'hover-hover:underline',
      'hover:underline',
      'group-hover/row:underline',
    ])
  })

  it('leaves descendant marks, focus marks, values and emcn alone', () => {
    const source = [
      "const a = '[&_a]:hover-hover:underline [&::highlight(find)]:underline focus-visible:underline'",
      "const b = 'no-underline underline-offset-2 decoration-2'",
      "const c = <TabStrip variant='underline' />",
      "const d = { textDecoration: 'underline' }",
    ].join('\n')
    expect(hits(COMPONENT, source, 'inline-link')).toEqual([])
    expect(
      hits(
        'packages/emcn/src/components/chip/chrome.ts',
        "const a = 'hover-hover:underline'",
        'inline-link'
      )
    ).toEqual([])
  })
})

describe('stock-leading', () => {
  const COMPONENT = 'apps/sim/components/secrets/secrets-editor.tsx'

  it("flags Tailwind's stock leadings and a unitless arbitrary one, in the app and emcn", () => {
    const source =
      "const a = 'leading-tight md:leading-snug leading-relaxed leading-[1.5] leading-[.6]'"
    expect(hits(COMPONENT, source, 'stock-leading')).toEqual([
      'leading-tight',
      'md:leading-snug',
      'leading-relaxed',
      'leading-[1.5]',
      'leading-[.6]',
    ])
    expect(
      hits(
        'packages/emcn/src/components/chip/chip.tsx',
        "const a = 'leading-normal'",
        'stock-leading'
      )
    ).toEqual(['leading-normal'])
  })

  it('flags a pixel line height the scale names', () => {
    const source = "const a = 'leading-[20px] md:leading-[22px] leading-[28px]!'"
    expect(hits(COMPONENT, source, 'stock-leading')).toEqual([
      'leading-[20px]',
      'md:leading-[22px]',
      'leading-[28px]!',
    ])
  })

  it('flags a rem line height that is a pixel value the scale names', () => {
    const source = "const a = '[&_p]:leading-[1.25rem] leading-[1.5rem] leading-[1.75rem]!'"
    expect(hits(COMPONENT, source, 'stock-leading')).toEqual([
      '[&_p]:leading-[1.25rem]',
      'leading-[1.5rem]',
      'leading-[1.75rem]!',
    ])
  })

  it('leaves a pixel or rem line height off the scale alone', () => {
    const source = "const a = 'leading-[26px] leading-[15px] leading-[1.625rem] leading-[1.3rem]'"
    expect(hits(COMPONENT, source, 'stock-leading')).toEqual([])
  })

  it('leaves the scale, a glyph box, a token and the mention chip alone', () => {
    const source =
      "const a = 'leading-4.5 leading-5.25 leading-body leading-none leading-[var(--x)]'"
    expect(hits(COMPONENT, source, 'stock-leading')).toEqual([])
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/mention/mention-chip.tsx',
        "const a = 'leading-[1.5]'",
        'stock-leading'
      )
    ).toEqual([])
  })
})

describe('scrim-colour', () => {
  it('flags a raw black backdrop in the app and emcn', () => {
    expect(
      hits(
        'packages/emcn/src/components/lightbox/lightbox.tsx',
        "const a = 'bg-black/80'",
        'scrim-colour'
      )
    ).toEqual(['bg-black/80'])
    expect(
      hits(
        'apps/sim/components/ui/dialog.tsx',
        "const a = 'data-[open]:bg-black bg-black/[.4]'",
        'scrim-colour'
      )
    ).toEqual(['data-[open]:bg-black', 'bg-black/[.4]'])
  })

  it('leaves the scrim tokens, other blacks and the workflow canvas alone', () => {
    const source = "const a = 'bg-[var(--scrim)] bg-[var(--scrim-media)] text-black bg-blacklist'"
    expect(hits('apps/sim/components/ui/dialog.tsx', source, 'scrim-colour')).toEqual([])
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/note-block/note.tsx',
        "const a = 'bg-black/10'",
        'scrim-colour'
      )
    ).toEqual([])
  })
})

describe('size-shorthand', () => {
  const COMPONENT = 'apps/sim/components/ui/thing.tsx'

  it('flags equal height and width under the same variants', () => {
    const source = [
      "const a = 'flex h-4 shrink-0 w-4'",
      "const b = 'h-full min-h-0 w-full'",
      "const c = '[&_[role=slider]]:h-4 [&_[role=slider]]:w-4'",
      "const d = 'h-[30px] w-[30px]'",
      "const e = 'h-4! w-4!'",
      "const f = 'md:h-3! md:w-3!'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'size-shorthand')).toEqual([
      'h-4 w-4 → size-4',
      'h-full w-full → size-full',
      '[&_[role=slider]]:h-4 [&_[role=slider]]:w-4 → [&_[role=slider]]:size-4',
      'h-[30px] w-[30px] → size-[30px]',
      'h-4! w-4! → size-4!',
      'md:h-3! md:w-3! → md:size-3!',
    ])
  })

  it('leaves different values, different variants, viewport units and min/max sizes alone', () => {
    const source = [
      "const a = 'h-4 w-5'",
      "const b = 'md:h-4 w-4'",
      "const c = 'h-screen w-screen'",
      "const d = 'min-h-full w-full'",
      "const e = 'size-4'",
      "const f = 'h-4! w-4'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'size-shorthand')).toEqual([])
  })

  it('reads every app and package, tests included, not only UI modules', () => {
    const source = "const a = 'block h-auto max-h-full w-auto'"
    for (const file of [
      'apps/sim/lib/charts/theme.ts',
      'apps/docs/components/ui/image.tsx',
      'packages/emcn/src/components/lightbox/lightbox.tsx',
      'apps/sim/components/ui/thing.test.tsx',
    ]) {
      expect(hits(file, source, 'size-shorthand')).toEqual(['h-auto w-auto → size-auto'])
    }
  })
})

describe('overlay-z-index', () => {
  const COMPONENT = 'apps/sim/components/ui/overlay.tsx'

  it('flags a raw z-index on a fixed layer', () => {
    const source = "const a = 'fixed inset-0 z-50'\nconst b = 'md:fixed z-[60]'"
    expect(hits(COMPONENT, source, 'overlay-z-index')).toEqual(['z-50', 'z-[60]'])
  })

  it('reads every string of one className as one list', () => {
    const source = "const a = <div className={cn('fixed inset-0', open && 'z-50')} />"
    expect(hits(COMPONENT, source, 'overlay-z-index')).toEqual(['z-50'])
    const apart = "const a = <div className='fixed' />\nconst b = <div className='z-10' />"
    expect(hits(COMPONENT, apart, 'overlay-z-index')).toEqual([])
  })

  it('leaves layer tokens and in-flow stacking alone', () => {
    const source = [
      "const a = 'fixed inset-0 z-[var(--z-modal)]'",
      "const b = 'absolute top-0 z-10'",
      "const c = 'relative z-30'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'overlay-z-index')).toEqual([])
  })
})

describe('hover-reveal', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/home/recents.tsx'

  it('flags a reveal that also needs the hidden element hovered', () => {
    const source = "const a = 'opacity-0 hover-hover:group-hover/recent:opacity-100'"
    expect(hits(COMPONENT, source, 'hover-reveal')).toEqual([
      'hover-hover:group-hover/recent:opacity-100',
    ])
  })

  it('leaves plain group-hover and an element hover inside a group state alone', () => {
    const source = [
      "const a = 'opacity-0 group-hover/recent:opacity-100 hover-hover:bg-[var(--surface-hover)]'",
      "const b = 'hover-hover:group-data-[node-selected]:bg-[var(--surface-2)]'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'hover-reveal')).toEqual([])
  })
})

describe('hover-scale', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/home/card.tsx'

  it('flags scale, translate and blur under every hover variant', () => {
    const source =
      "const a = 'hover:scale-105 group-hover:scale-110 group-hover/card:blur-sm hover-hover:-scale-x-100 group-hover:-translate-y-0.5'"
    expect(hits(COMPONENT, source, 'hover-scale')).toEqual([
      'hover:scale-105',
      'group-hover:scale-110',
      'group-hover/card:blur-sm',
      'hover-hover:-scale-x-100',
      'group-hover:-translate-y-0.5',
    ])
  })

  it('leaves press feedback, unhovered scale and non-UI modules alone', () => {
    const source = "const a = 'active:scale-[0.96] scale-100 hover:bg-[var(--surface-hover)]'"
    expect(hits(COMPONENT, source, 'hover-scale')).toEqual([])
    expect(hits('apps/sim/lib/x/y.ts', "const a = 'hover:scale-105'", 'hover-scale')).toEqual([])
  })
})

describe('transition-all', () => {
  it('flags transition-all at rest and behind variants, in the app, emcn and the canvas renderer', () => {
    const source = "const a = cn('transition-all duration-200', 'md:transition-all')"
    expect(
      hits('apps/sim/app/workspace/[workspaceId]/tables/table.tsx', source, 'transition-all')
    ).toEqual(['transition-all', 'md:transition-all'])
    expect(
      hits('packages/emcn/src/components/chip/chip.tsx', source, 'transition-all')
    ).toHaveLength(2)
    expect(
      hits('packages/workflow-renderer/src/note/block-view.tsx', source, 'transition-all')
    ).toHaveLength(2)
  })

  it('flags a bare transition class, which animates a list nobody named', () => {
    const source = "const a = cn('transition duration-150', 'hover:transition')"
    expect(hits('apps/sim/app/workspace/row.tsx', source, 'transition-all')).toEqual([
      'transition',
      'hover:transition',
    ])
  })

  it("leaves a string that is just 'transition' (a value, not a class list) alone", () => {
    const source = "const a = <Field name='transition' />\nconst b = { property: 'transition' }"
    expect(hits('apps/sim/app/workspace/row.tsx', source, 'transition-all')).toEqual([])
  })

  it('leaves an explicit property list, a look-alike and tests alone', () => {
    const source = "const a = 'transition-colors transition-[opacity,scale] transition-allowed'"
    expect(hits('apps/sim/app/workspace/row.tsx', source, 'transition-all')).toEqual([])
    expect(
      hits('apps/sim/app/workspace/row.test.tsx', "const a = 'transition-all'", 'transition-all')
    ).toEqual([])
  })
})

describe('raw-easing', () => {
  it('flags ease-in and a literal curve in a class, in the app, emcn and the canvas renderer', () => {
    const source =
      "const a = cn('ease-in duration-150', 'md:ease-[cubic-bezier(0.4,0,0.2,1)] [transition-timing-function:cubic-bezier(0.2,0,0,1)]')"
    expect(hits('apps/sim/app/workspace/[workspaceId]/w/bar.tsx', source, 'raw-easing')).toEqual([
      'ease-in',
      'md:ease-[cubic-bezier(0.4,0,0.2,1)]',
      '[transition-timing-function:cubic-bezier(0.2,0,0,1)]',
    ])
    expect(hits('packages/emcn/src/components/chip/chip.tsx', source, 'raw-easing')).toHaveLength(3)
    expect(
      hits('packages/workflow-renderer/src/note/block-view.tsx', source, 'raw-easing')
    ).toHaveLength(3)
  })

  it('flags a framer ease written as a curve array or a named curve', () => {
    const source = [
      'const a = { duration: 0.2, ease: [0.2, 0, 0, 1] as const }',
      "const b = <motion.div transition={{ ease: 'easeInOut' }} />",
    ].join('\n')
    expect(lines('packages/emcn/src/components/toast/toast.tsx', source, 'raw-easing')).toEqual([
      1, 2,
    ])
  })

  it('flags a framer ease bound to a curve array the file declares', () => {
    const source = [
      'const CURVE = [0.4, 0, 0.2, 1] as const',
      'const a = { duration: 0.2, ease: CURVE }',
    ].join('\n')
    expect(hits('apps/sim/app/workspace/row.tsx', source, 'raw-easing')).toEqual(['ease: CURVE'])
  })

  it('leaves an ease bound to an imported or non-array constant alone', () => {
    const source = [
      "import { EASE_IN_OUT } from '@sim/emcn'",
      "const SPRING = 'spring'",
      'const a = { ease: EASE_IN_OUT }',
      'const b = { ease: SPRING }',
    ].join('\n')
    expect(hits('apps/sim/app/workspace/row.tsx', source, 'raw-easing')).toEqual([])
  })

  it('leaves the tokens, a linear ease, look-alikes, plain CSS and tests alone', () => {
    const source = [
      "const a = 'ease-out ease-in-out ease-linear ease-[var(--ease-out)] animate-in'",
      'const b = { ease: EASE_OUT, duration: 0.2 }',
      "const c = { ease: 'linear', repeat: Infinity }",
      "const d = 'transition: clip-path 0.2s cubic-bezier(0.4, 0, 0.2, 1);'",
    ].join('\n')
    expect(hits('apps/sim/app/workspace/row.tsx', source, 'raw-easing')).toEqual([])
    expect(
      hits('apps/sim/app/workspace/row.test.tsx', "const a = 'ease-in'", 'raw-easing')
    ).toEqual([])
  })
})

describe('press-scale', () => {
  it('flags a hand-written press scale outside emcn', () => {
    const source =
      "const a = cn('active:scale-[0.96]', 'active:not-disabled:scale-97 motion-safe:active:scale-95')"
    expect(hits('apps/sim/app/workspace/[workspaceId]/w/bar.tsx', source, 'press-scale')).toEqual([
      'active:scale-[0.96]',
      'active:not-disabled:scale-97',
      'motion-safe:active:scale-95',
    ])
    expect(
      hits('packages/workflow-renderer/src/note/block-view.tsx', source, 'press-scale')
    ).toHaveLength(3)
  })

  it('leaves emcn, an unpressed scale and other press states alone', () => {
    const source = "const a = 'active:scale-[0.96] scale-95 active:bg-[var(--surface-active)]'"
    expect(hits('packages/emcn/src/components/chip/chrome.ts', source, 'press-scale')).toEqual([])
    expect(
      hits(
        'apps/sim/app/workspace/row.tsx',
        "const a = 'scale-95 active:opacity-80'",
        'press-scale'
      )
    ).toEqual([])
  })
})

describe('press-scale-bare', () => {
  const FILE = 'apps/sim/app/workspace/[workspaceId]/home/mic.tsx'

  it('flags the press beside bg-transparent in a call, an array or a template', () => {
    const source = [
      "const a = cn('size-6 bg-transparent p-0', pressScaleClass)",
      "const b = ['border-none bg-transparent', pressScaleClass].join(' ')",
      'const c = `bg-transparent ${open && pressScaleClass}`',
    ].join('\n')
    expect(lines(FILE, source, 'press-scale-bare')).toEqual([1, 2, 3])
    expect(
      hits('packages/workflow-renderer/src/note/block-view.tsx', source, 'press-scale-bare')
    ).toHaveLength(3)
  })

  it('flags a ghost or quiet Button, a conditional branch included, with no fill at rest', () => {
    const source = [
      "const a = <Button variant={on ? 'active' : 'ghost'} className={cn('size-7', pressScaleClass)} />",
      "const b = <Button variant='quiet' className={cn('hover-hover:bg-[var(--surface-hover)]', pressScaleClass)} />",
    ].join('\n')
    expect(hits(FILE, source, 'press-scale-bare')).toEqual([
      "Button variant 'ghost' with pressScaleClass",
      "Button variant 'quiet' with pressScaleClass",
    ])
  })

  it('reports a Button that is both bare and bg-transparent once', () => {
    const source =
      "const a = <Button variant='ghost' className={cn('bg-transparent', pressScaleClass)} />"
    expect(hits(FILE, source, 'press-scale-bare')).toEqual([
      "Button variant 'ghost' with pressScaleClass",
    ])
  })

  it('leaves filled controls, a tinted ghost Button, other files and emcn alone', () => {
    const source = [
      "const a = <Button className={cn('size-6', pressScaleClass)} />",
      "const b = <Button variant='active' className={pressScaleClass} />",
      "const c = <Button variant='ghost' className={cn('bg-[var(--surface-2)]! hover-hover:bg-transparent', pressScaleClass)} />",
      "const d = cn('bg-[var(--surface-5)] hover-hover:bg-transparent', pressScaleClass)",
      "const e = <Chip variant='ghost' className={cn('bg-transparent')} />",
      "const f = cn('bg-transparent', other)",
    ].join('\n')
    expect(hits(FILE, source, 'press-scale-bare')).toEqual([])
    expect(
      hits(
        'packages/emcn/src/components/chip/chip.tsx',
        "const a = cn('bg-transparent', pressScaleClass)",
        'press-scale-bare'
      )
    ).toEqual([])
  })
})

describe('arbitrary-radius-shadow', () => {
  const COMPONENT = 'apps/sim/components/ui/panel.tsx'

  it('flags literal radii and shadows, per side and behind variants', () => {
    const source =
      "const a = 'rounded-[5px] rounded-t-[13px] md:rounded-tl-[2px] shadow-[0_2px_0_0_var(--border)]'"
    expect(hits(COMPONENT, source, 'arbitrary-radius-shadow')).toEqual([
      'rounded-[5px]',
      'rounded-t-[13px]',
      'md:rounded-tl-[2px]',
      'shadow-[0_2px_0_0_var(--border)]',
    ])
  })

  it('leaves tokens, one variable and inherit alone', () => {
    const source =
      "const a = 'rounded-lg rounded-card shadow-medium rounded-[var(--auth-control-radius)] rounded-[inherit] shadow-[var(--shadow-kbd)]'"
    expect(hits(COMPONENT, source, 'arbitrary-radius-shadow')).toEqual([])
  })
})

describe('selection-colour', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/editor.tsx'

  it('flags a selection fill naming another token, in the app and in emcn', () => {
    const source =
      "const a = cn('selection:bg-[var(--selection-bg)] selection:text-[var(--text-primary)]', 'md:selection:bg-[var(--brand-blue)]')"
    expect(hits(COMPONENT, source, 'selection-colour')).toEqual([
      'selection:bg-[var(--selection-bg)]',
      'selection:text-[var(--text-primary)]',
      'md:selection:bg-[var(--brand-blue)]',
    ])
    expect(
      hits(
        COMPONENT,
        "const a = 'selection:bg-[var(--selection-muted)] selection:text-white'",
        'selection-colour'
      )
    ).toEqual(['selection:text-white'])
    expect(
      hits(
        'packages/emcn/src/components/code/code.tsx',
        "const a = 'selection:bg-[var(--selection-bg)]'",
        'selection-colour'
      )
    ).toEqual(['selection:bg-[var(--selection-bg)]'])
  })

  it('leaves the shared token, plain fills and non-UI modules alone', () => {
    const source =
      "const a = 'selection:bg-[var(--selection-muted)] bg-[var(--selection-bg)] text-[var(--text-primary)]'"
    expect(hits(COMPONENT, source, 'selection-colour')).toEqual([])
    const override = "const a = 'selection:bg-[var(--selection-bg)]'"
    expect(hits('apps/sim/lib/feature/theme.ts', override, 'selection-colour')).toEqual([])
  })
})

describe('arbitrary-spacing', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/row.tsx'

  it('flags spacing and size set to a pixel literal, naming the scale class', () => {
    const source = [
      "const a = <div className='gap-[8px] w-[354px] md:-mt-[2px] max-h-[320px]!' />",
      "const b = cn('h-[1px]', 'size-[24px] inset-x-[0px]')",
    ].join('\n')
    expect(hits(COMPONENT, source, 'arbitrary-spacing')).toEqual([
      'gap-[8px] → gap-2',
      'w-[354px] → w-88.5',
      'md:-mt-[2px] → md:-mt-0.5',
      'max-h-[320px]! → max-h-80!',
      'h-[1px] → h-px',
      'size-[24px] → size-6',
      'inset-x-[0px] → inset-x-0',
    ])
    expect(
      hits('packages/emcn/src/components/x/x.tsx', "const a = 'p-[6px]'", 'arbitrary-spacing')
    ).toEqual(['p-[6px] → p-1.5'])
  })

  it('flags a rem value that is a whole number of pixels, naming the scale class', () => {
    const source = "const a = 'min-w-[4.5rem] md:min-w-[8rem] p-[.25rem]'"
    expect(hits(COMPONENT, source, 'arbitrary-spacing')).toEqual([
      'min-w-[4.5rem] → min-w-18',
      'md:min-w-[8rem] → md:min-w-32',
      'p-[.25rem] → p-1',
    ])
  })

  it('leaves a rem value that is a fractional pixel alone', () => {
    expect(hits(COMPONENT, "const a = 'px-[0.2rem] w-[0.03rem]'", 'arbitrary-spacing')).toEqual([])
  })

  it('leaves the scale, tokens, calcs, other units, other utilities and non-UI code alone', () => {
    const source =
      "const a = 'gap-2 w-88.5 w-[var(--sidebar-width)] h-[calc(100%-8px)] w-[50%] h-[1.5px] text-[13px] rounded-[4px] translate-x-[2px]'"
    expect(hits(COMPONENT, source, 'arbitrary-spacing')).toEqual([])
    const literal = "const a = 'w-[354px]'"
    expect(hits('apps/sim/lib/feature/layout.ts', literal, 'arbitrary-spacing')).toEqual([])
    expect(hits('apps/sim/app/workspace/row.test.tsx', literal, 'arbitrary-spacing')).toEqual([])
  })
})

describe('negative-spacing', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/row.tsx'

  it('flags a whole-pixel value signed inside the brackets, naming the signed scale class', () => {
    const source =
      "const a = <div className='max-md:before:inset-[-15px] left-[-1px] right-[-7px]! mt-[-0.5rem] -mt-[-4px]' />"
    expect(hits(COMPONENT, source, 'negative-spacing')).toEqual([
      'max-md:before:inset-[-15px] → max-md:before:-inset-3.75',
      'left-[-1px] → -left-px',
      'right-[-7px]! → -right-1.75!',
      'mt-[-0.5rem] → -mt-2',
      '-mt-[-4px] → mt-1',
    ])
    expect(hits(COMPONENT, source, 'arbitrary-spacing')).toEqual([])
  })

  it('leaves a signed fractional pixel and a signed calc alone', () => {
    const source = "const a = 'mt-[-0.2rem] top-[calc(-1*var(--x))]'"
    expect(hits(COMPONENT, source, 'negative-spacing')).toEqual([])
  })
})

describe('styling rules in the extension and desktop shells', () => {
  it('reads raw colours, raw overlay z-indexes, size pairs and native titles there', () => {
    const source = [
      "const a = <div className='fixed inset-0 z-50 bg-[#fff]' />",
      "const b = <span className='h-4 w-4' title='Close' />",
      "const c = <p className='text-[13px]' />",
      "const d = <div className='hover:scale-105 rounded-[7px]' />",
    ].join('\n')
    for (const file of [
      'apps/extension/src/site-access.tsx',
      'apps/desktop/src/renderer/offline/index.tsx',
    ]) {
      const rules = findViolations(file, source).map(({ rule }) => rule)
      expect(rules.sort()).toEqual(
        [
          'arbitrary-radius-shadow',
          'hover-scale',
          'native-title',
          'overlay-z-index',
          'raw-colour',
          'size-shorthand',
          'text-size-literal',
        ].sort()
      )
    }
  })

  it("does not read the desktop main process or the app's own rules there", () => {
    const source = "const a = <div className='fixed z-50 bg-[#fff]'>Loading</div>"
    expect(findViolations('apps/desktop/src/main/window.tsx', source)).toEqual([])
    expect(
      findViolations('apps/extension/src/sidepanel.tsx', source).map(({ rule }) => rule)
    ).not.toContain('loading-state')
  })
})

describe('disclosure-chevron', () => {
  const FILE = 'apps/sim/app/workspace/row.tsx'
  const jsx = (...elements: string[]) => `const view = (\n<>\n${elements.join('\n')}\n</>\n)`

  it('flags a chevron turned by hand, however the turn is written', () => {
    const source = jsx(
      "<ChevronDown className={cn('size-3.5 transition-transform', !open && '-rotate-90')} />",
      "<ChevronRight className={open ? 'size-3.5 rotate-90' : 'size-3.5'} />",
      "<ChevronDown className={cn(disclosureChevronClass, open && 'rotate-180')} />",
      "<ChevronUp className='rotate-180' />"
    )
    expect(hits(FILE, source, 'disclosure-chevron')).toEqual([
      'ChevronDown -rotate-90',
      'ChevronRight rotate-90',
      'ChevronDown rotate-180',
      'ChevronUp rotate-180',
    ])
  })

  it('flags a swap between two chevrons on an open state, as a component or as an element', () => {
    const source = jsx(
      '<Chip leftIcon={open ? ChevronDown : ChevronRight}>Details</Chip>',
      '{open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}'
    )
    expect(hits(FILE, source, 'disclosure-chevron')).toEqual([
      'ChevronDown / ChevronRight',
      'ChevronDown / ChevronRight',
    ])
  })

  it("allows DisclosureChevron, a still chevron, a menu trigger turning with its menu's open state and other rotated icons", () => {
    const source = jsx(
      '<DisclosureChevron expanded={open} />',
      "<ChevronRight className='size-3.5 text-[var(--text-icon)]' />",
      "<ChevronDown className='size-3.5 group-data-[state=open]:rotate-180' />",
      "<PanelLeft className='rotate-180' />",
      '<Chip leftIcon={open ? ChevronDown : Plus}>Add</Chip>',
      '{sorted ? <ChevronUp /> : null}'
    )
    expect(hits(FILE, source, 'disclosure-chevron')).toEqual([])
  })

  it("reads UI modules only: emcn's own components and tests are not read", () => {
    const source = "const a = <ChevronDown className={cn(open && 'rotate-180')} />"
    expect(
      hits('packages/emcn/src/components/combobox/combobox.tsx', source, 'disclosure-chevron')
    ).toEqual([])
    expect(hits('apps/sim/app/workspace/row.test.tsx', source, 'disclosure-chevron')).toEqual([])
  })
})

describe('touch-size', () => {
  const FILE = 'apps/sim/app/workspace/[workspaceId]/components/thing/thing.tsx'

  it('flags a call site sizing a control up for touch, under any variants', () => {
    const source = [
      "const a = <Button className='pointer-coarse:size-11' />",
      "const b = <Chip className='flex max-md:pointer-coarse:size-11' />",
      "const c = cn('md:hidden', 'max-md:pointer-coarse:size-11')",
    ].join('\n')
    expect(hits(FILE, source, 'touch-size')).toEqual([
      'pointer-coarse:size-11',
      'max-md:pointer-coarse:size-11',
      'max-md:pointer-coarse:size-11',
    ])
  })

  it('flags a size-11 whose coarse-pointer variant is followed by another variant', () => {
    const source = "const a = <Button className='pointer-coarse:max-md:size-11' />"
    expect(hits(FILE, source, 'touch-size')).toEqual(['pointer-coarse:max-md:size-11'])
  })

  it("leaves other touch sizing, plain sizes and emcn's own source alone", () => {
    const source =
      "const a = 'size-11 max-md:size-11 pointer-coarse:h-11 pointer-coarse:min-h-11 pointer-coarse:size-12 pointer-coarse:after:size-11'"
    expect(hits(FILE, source, 'touch-size')).toEqual([])
    expect(
      hits(
        'packages/emcn/src/components/details-panel/details-panel.tsx',
        "const a = 'max-md:pointer-coarse:size-11'",
        'touch-size'
      )
    ).toEqual([])
  })
})

describe('composer-frame', () => {
  it('flags a hand-rolled composer frame outside the shared shell', () => {
    const source = "const a = <div className='relative rounded-composer border p-3' />"
    expect(
      hits('apps/sim/app/(interfaces)/chat/components/input/input.tsx', source, 'composer-frame')
    ).toEqual(['rounded-composer'])
    expect(
      hits(
        'apps/sim/app/o/[organizationId]/components/search-input-bar.tsx',
        source,
        'composer-frame'
      )
    ).toEqual(['rounded-composer'])
  })

  it('leaves the shared shell and other radii alone', () => {
    expect(
      hits(
        'apps/sim/components/chat/composer/composer-frame.tsx',
        "const a = 'rounded-composer border'",
        'composer-frame'
      )
    ).toEqual([])
    expect(
      hits(
        'apps/sim/app/workspace/page.tsx',
        "const a = 'rounded-2xl rounded-lg'",
        'composer-frame'
      )
    ).toEqual([])
  })
})
