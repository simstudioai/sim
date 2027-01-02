import { describe, expect, it } from 'vitest'
import { hits, lines } from './testing'

const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/row.tsx'

describe('search-filter-value', () => {
  it('flags useDebounce on a search term, however it is read', () => {
    const source = [
      'const a = useDebounce(searchQuery, SEARCH_DEBOUNCE_MS)',
      'const b = useDebounce(selectorSearch.trim(), SEARCH_DEBOUNCE_MS)',
      "const c = useDebounce(suggestionQuery ?? '', 200)",
      'const d = useDebounce(filters.term.toLowerCase(), 300)',
      'const e = useDebounce(filterText, 300)',
    ].join('\n')
    expect(lines(COMPONENT, source, 'search-filter-value')).toEqual([1, 2, 3, 4, 5])
    expect(hits('apps/sim/hooks/use-people.ts', source, 'search-filter-value')).toHaveLength(5)
  })

  it('leaves debounced values that are not a search, the settled hook, and tests alone', () => {
    const source = [
      'const a = useDebounce(selectedLogId, 300)',
      'const b = useDebounce(date, 300)',
      'const c = useDebounce(scale, 100) || scale',
      'const d = useDebounce(filters, 300)',
      'const e = useSearchFilterValue(searchQuery, SEARCH_DEBOUNCE_MS).trim()',
      'const f = useDebounce(terminalWidth, 100)',
    ].join('\n')
    expect(hits(COMPONENT, source, 'search-filter-value')).toEqual([])
    expect(
      hits('apps/sim/app/row.test.tsx', 'useDebounce(search, 1)', 'search-filter-value')
    ).toEqual([])
  })
})

describe('confirm-contract', () => {
  const modal = (open: string, onClick: string) =>
    `const m = <ChipConfirmModal open={${open}} onOpenChange={setOpen} confirm={{ label: 'Delete', onClick: ${onClick} }} />`

  it('flags a fire-and-forget mutate, a self-close and a swallowed catch', () => {
    expect(hits(COMPONENT, modal('open', '() => remove.mutate(id)'), 'confirm-contract')).toEqual([
      '.mutate(',
    ])
    expect(
      hits(
        COMPONENT,
        modal(
          'Boolean(pendingDelete)',
          'async () => { await remove.mutateAsync(id); setPendingDelete(null) }'
        ),
        'confirm-contract'
      )
    ).toEqual(['setPendingDelete(…)'])
    expect(
      hits(
        COMPONENT,
        modal(
          'isOpen',
          'async () => { try { await remove.mutateAsync(id) } catch (e) { toast(e) } }'
        ),
        'confirm-contract'
      )
    ).toEqual(['catch'])
  })

  it('follows a handler the file declares, as a function, a const or a useCallback', () => {
    const declared = [
      'function handleDelete() { remove.mutate(id) }',
      modal('open', 'handleDelete'),
    ].join('\n')
    expect(hits(COMPONENT, declared, 'confirm-contract')).toEqual(['.mutate('])
    const callback = [
      'const handleDelete = useCallback(() => { setOpen(false) }, [])',
      modal('open', 'handleDelete'),
    ].join('\n')
    expect(hits(COMPONENT, callback, 'confirm-contract')).toEqual(['setOpen(…)'])
  })

  it('allows a returned promise, a rethrowing catch, teardown of other state, and opening', () => {
    const fine = [
      modal('open', '() => remove.mutateAsync(id)'),
      modal('open', 'async () => { try { await run() } catch (e) { log(e); throw e } }'),
      modal('open', 'async () => { try { await run() } catch (e) { return Promise.reject(e) } }'),
      modal('Boolean(target)', 'async () => { await run(); setSelection(null) }'),
      modal('open', 'async () => { await run(); setOpen(true) }'),
    ].join('\n')
    expect(hits(COMPONENT, fine, 'confirm-contract')).toEqual([])
  })
})

describe('confirm-label', () => {
  it('flags a destructive verb that repeats its noun, and passes the bare verb and `… all`', () => {
    const source = [
      "const a = <ChipConfirmModal confirm={{ label: 'Delete account', onClick: run }} />",
      "const b = <ChipConfirmModal confirm={{ label: 'Revoke key', onClick: run }} />",
      "const c = <ChipConfirmModal confirm={{ label: 'Delete', onClick: run }} />",
      "const d = <ChipConfirmModal confirm={{ label: 'Remove all', onClick: run }} />",
      "const e = <ChipConfirmModal confirm={{ label: 'Discard draft', onClick: run }} />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'confirm-label')).toEqual(['Delete account', 'Revoke key'])
  })
})

describe('popover-panel-focus', () => {
  const popover = (props: string, body: string) =>
    [
      "import { Chip, PopoverContent } from '@sim/emcn'",
      `const p = <PopoverContent${props}>${body}</PopoverContent>`,
    ].join('\n')

  it('flags a default popover that renders focusable controls itself', () => {
    expect(hits(COMPONENT, popover('', '<Chip>View all</Chip>'), 'popover-panel-focus')).toEqual([
      '<PopoverContent> renders <Chip>',
    ])
    expect(
      hits(
        COMPONENT,
        popover(" appearance='default'", '<div><a href={u}>x</a></div>'),
        'popover-panel-focus'
      )
    ).toEqual(['<PopoverContent> renders <a>'])
    const linked = [
      "import Link from 'next/link'",
      "import { PopoverContent } from '@sim/emcn'",
      "const p = <PopoverContent appearance='tooltip'><Link href={u}>x</Link></PopoverContent>",
    ].join('\n')
    expect(hits(COMPONENT, linked, 'popover-panel-focus')).toEqual([
      '<PopoverContent> renders <Link>',
    ])
  })

  it('leaves a panel, its own focus handling, a typeahead anchor and text-only content alone', () => {
    expect(
      hits(COMPONENT, popover(" appearance='panel'", '<Chip>x</Chip>'), 'popover-panel-focus')
    ).toEqual([])
    expect(
      hits(
        COMPONENT,
        popover(' onOpenAutoFocus={focusFirst}', '<Chip>x</Chip>'),
        'popover-panel-focus'
      )
    ).toEqual([])
    expect(hits(COMPONENT, popover('', '<p>Saved</p>'), 'popover-panel-focus')).toEqual([])
    const typeahead = popover('', '<Chip>x</Chip>').replace(
      'PopoverContent }',
      'PopoverAnchor, PopoverContent }'
    )
    expect(hits(COMPONENT, typeahead, 'popover-panel-focus')).toEqual([])
  })
})

describe('clickable-badge', () => {
  it('flags a Badge with onClick anywhere, and leaves a status badge alone', () => {
    const source = [
      "import { Badge } from '@sim/emcn'",
      'const a = <Badge onClick={fix}>Update</Badge>',
      "const b = <Badge variant='red'>Failed</Badge>",
    ].join('\n')
    expect(lines(COMPONENT, source, 'clickable-badge')).toEqual([2])
    expect(lines('packages/workflow-renderer/src/block.tsx', source, 'clickable-badge')).toEqual([
      2,
    ])
  })
})

describe('stable-action-id', () => {
  it('flags an action whose label flips with state and that sets no id', () => {
    const source = [
      "const a = [{ label: pending ? 'Adding…' : 'Add', icon: Plus, onSelect: add }]",
      "const b = [{ label: open ? 'Close' : 'Open', href: url, icon: Eye }]",
    ].join('\n')
    expect(lines(COMPONENT, source, 'stable-action-id')).toEqual([1, 2])
  })

  it('leaves an action with an id or a spread, a fixed label, and picker options alone', () => {
    const source = [
      "const a = [{ id: 'add', label: pending ? 'Adding…' : 'Add', icon: Plus, onSelect: add }]",
      "const b = [{ ...base, label: pending ? 'Adding…' : 'Add', onSelect: add }]",
      'const c = [{ label: `Hide ${noun}`, icon: EyeOff, onSelect: hide }]',
      "const d = [{ value: 'new', label: n ? 'Connect another' : 'Connect', onSelect: connect }]",
      "const e = { label: open ? 'Close' : 'Open' }",
    ].join('\n')
    expect(hits(COMPONENT, source, 'stable-action-id')).toEqual([])
  })
})

describe('disabled-reason', () => {
  const chip = "import { Button, Chip } from '@sim/emcn'"

  it('flags a disabled control or menu action that does not say why', () => {
    const source = [
      chip,
      'const a = <Chip disabled={!canEdit} onClick={edit}>Edit</Chip>',
      "const b = <Button size='icon' disabled aria-label='Close' />",
      "const c = [{ label: 'Rename', icon: Pencil, onSelect: rename, disabled: locked }]",
    ].join('\n')
    expect(hits(COMPONENT, source, 'disabled-reason')).toEqual(['<Chip>', '<Button>', 'action'])
  })

  it('accepts a reason, a spread, a submit, a form action and a pending label on the condition', () => {
    const source = [
      chip,
      "const a = <Chip disabled={!canEdit} disabledReason='Only editors can rename'>Edit</Chip>",
      'const b = <Chip disabled={x} {...rest}>Edit</Chip>',
      "const c = <Chip type='submit' disabled={!valid}>Save</Chip>",
      "const d = <Chip disabled={saving}>{saving ? 'Saving…' : 'Save'}</Chip>",
      "const e = [{ label: 'Rename', onSelect: rename, disabled: locked, disabledReason: why }]",
      "const f = [{ label: 'Rename', onSelect: rename, ...disabledBy(why) }]",
      "const g = [{ label: busy ? 'Renaming…' : 'Rename', onSelect: rename, disabled: busy }]",
      "const h = <ChipModal primaryAction={{ label: 'Save', onSelect: save, disabled: !valid }} />",
      'const i = <Chip disabled={false}>Edit</Chip>',
      "const j = [{ value: 'a', label: 'A', onSelect: pick, disabled: taken }]",
    ].join('\n')
    expect(hits(COMPONENT, source, 'disabled-reason')).toEqual([])
  })

  it('does not read route loaders, the resource chrome fallback or tests', () => {
    const source = `${chip}\nconst a = <Chip disabled>New</Chip>`
    for (const file of [
      'apps/sim/app/workspace/[workspaceId]/files/loading.tsx',
      'apps/sim/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback/resource-chrome-fallback.tsx',
      'apps/sim/app/workspace/[workspaceId]/files/row.test.tsx',
    ]) {
      expect(hits(file, source, 'disabled-reason')).toEqual([])
    }
  })
})

describe('shortcut-literal', () => {
  it('flags a hint that hard-codes a modifier or Enter', () => {
    const source = [
      "const a = <Tooltip.Shortcut keys='Shift+Enter'>Previous</Tooltip.Shortcut>",
      "const b = <Tooltip.Shortcut keys='Enter'>Next</Tooltip.Shortcut>",
      "const c = <Tooltip.Shortcut keys={'⌘K'}>Search</Tooltip.Shortcut>",
    ].join('\n')
    expect(hits(COMPONENT, source, 'shortcut-literal')).toEqual(['Shift+Enter', 'Enter', '⌘K'])
  })

  it('accepts formatShortcut and keys with one form everywhere', () => {
    const source = [
      "const a = <Tooltip.Shortcut keys={formatShortcut('Enter', { primary: false })}>Next</Tooltip.Shortcut>",
      "const b = <Tooltip.Shortcut keys='Esc'>Close</Tooltip.Shortcut>",
      "const c = <Tooltip.Shortcut keys='/'>Search</Tooltip.Shortcut>",
    ].join('\n')
    expect(hits(COMPONENT, source, 'shortcut-literal')).toEqual([])
  })

  it('flags a macOS modifier glyph written into copy, where Windows and Linux show it too', () => {
    const source = [
      "const a = 'Press ⌘K to search'",
      'const b = <p>Press ⌥⇧⌘F to find</p>',
      'const c = `Press ⌃${key}`',
      "const d = <Chip aria-label='⌫ deletes' />",
    ].join('\n')
    expect(lines(COMPONENT, source, 'shortcut-literal')).toEqual([1, 2, 3, 4])
    expect(lines('apps/extension/src/sidepanel.tsx', source, 'shortcut-literal')).toEqual([
      1, 2, 3, 4,
    ])
    expect(lines('packages/emcn/src/components/kbd.tsx', source, 'shortcut-literal')).toEqual([
      1, 2, 3, 4,
    ])
  })

  it('accepts a glyph in a module that renders each platform its own label, and in a comment', () => {
    const platformAware = [
      "const hint = isMacPlatform() ? 'Press ⌘K' : 'Press Ctrl+K'",
      "const label = navigator.platform.startsWith('Mac') ? '⌘⌥↑' : 'F6'",
    ]
    for (const line of platformAware)
      expect(hits('apps/extension/src/sidepanel.tsx', line, 'shortcut-literal')).toEqual([])
    const elsewhere = [
      '// ⌘K opens the palette',
      "const keys = formatShortcut('K')",
      'const e = <kbd>↵</kbd>',
    ].join('\n')
    expect(hits(COMPONENT, elsewhere, 'shortcut-literal')).toEqual([])
    expect(hits('apps/sim/lib/core/utils/keys.ts', "const a = '⌘K'", 'shortcut-literal')).toEqual(
      []
    )
    expect(
      hits('apps/sim/app/workspace/row.test.tsx', "const a = '⌘K'", 'shortcut-literal')
    ).toEqual([])
  })
})

describe('shortcut-letter', () => {
  it('flags a letter compared beside the primary modifier, however the test is written', () => {
    const source = [
      "const a = (e.metaKey || e.ctrlKey) && e.key === 'a'",
      "if (!(e.metaKey || e.ctrlKey) || e.key !== 'f') return",
      "const b = (e.key === 'z' || e.key === 'Z') && (e.metaKey || e.ctrlKey) && !e.shiftKey",
      "const c = hasPrimaryModifier(e) && !e.altKey && e.key.toLowerCase() === 'g'",
    ].join('\n')
    expect(lines(COMPONENT, source, 'shortcut-letter')).toEqual([1, 2, 3, 3, 4])
  })

  it('flags a modifier read into a local and a letter tested on a later line', () => {
    const source = [
      'function onKey(event) {',
      '  const primary = event.metaKey || (!mac && event.ctrlKey)',
      '  if (!primary) return true',
      "  if (event.key.toLowerCase() !== 'k') return true",
      '}',
    ].join('\n')
    expect(lines(COMPONENT, source, 'shortcut-letter')).toEqual([4])
  })

  it('flags an early return that compares a letter beside the modifier, or handles it', () => {
    const source = [
      'function onKey(e) {',
      "  if ((e.metaKey || e.ctrlKey) && e.key === 'z') return",
      '  if (e.metaKey) { undo() }',
      "  if (e.key === 'y') redo()",
      '}',
    ].join('\n')
    expect(lines(COMPONENT, source, 'shortcut-letter')).toEqual([2, 4])
  })

  it('leaves the shared matcher, a modifier that is only ruled out, non-letters and tests alone', () => {
    const source = [
      "const a = (e) => matchesShortcut(e, 'z', { shift: true })",
      "const b = (e) => e.shiftKey && e.key === 'L' && !e.ctrlKey && !e.metaKey",
      "const c = (e) => (e.metaKey || e.ctrlKey) && e.key === ' '",
      "const d = (e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter'",
      "const e2 = (e) => e.key === 'a' || e.key === 'b'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'shortcut-letter')).toEqual([])
    const guarded = [
      'function onKey(e) {',
      '  if (e.metaKey || e.ctrlKey) return',
      "  if (e.key === 'j') next()",
      '}',
    ].join('\n')
    expect(hits(COMPONENT, guarded, 'shortcut-letter')).toEqual([])
    expect(
      hits('apps/sim/app/row.test.tsx', "const a = e.metaKey && e.key === 'a'", 'shortcut-letter')
    ).toEqual([])
  })
})

describe('find-shortcut-owner', () => {
  it('flags a Cmd/Ctrl+F test outside useFindShortcut', () => {
    const source = [
      "const a = matchesShortcut(e, 'f')",
      'function onKey(event) {',
      '  if (!hasPrimaryModifier(event)) return',
      '  const key = event.key.toLowerCase()',
      "  if (key === 'f') openFind()",
      '}',
      "const b = { id: 'find', shortcut: 'Mod+F' }",
    ].join('\n')
    expect(lines(COMPONENT, source, 'find-shortcut-owner')).toEqual([1, 5, 7])
  })

  it('leaves useFindShortcut itself, the builder command, other letters and unmodified keys alone', () => {
    const owner = "const a = matchesShortcut(event, 'f')"
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/components/find-bar/use-find-shortcut.ts',
        owner,
        'find-shortcut-owner'
      )
    ).toEqual([])
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/utils/commands.ts',
        "const c = { shortcut: 'Mod+F' }",
        'find-shortcut-owner'
      )
    ).toEqual([])
    const source = [
      "const a = matchesShortcut(e, 'e')",
      "function onKey(event) { if (event.key === 'f') toggleFullscreen() }",
    ].join('\n')
    expect(hits(COMPONENT, source, 'find-shortcut-owner')).toEqual([])
  })

  it('keeps each handler to its own scope', () => {
    const source = [
      'function Viewer() {',
      '  const onSave = (e) => { if (e.metaKey && e.key === "Enter") save() }',
      "  const onKey = (e) => { if (e.key === 'f') toggleFullscreen() }",
      '}',
    ].join('\n')
    expect(hits(COMPONENT, source, 'find-shortcut-owner')).toEqual([])
    expect(hits(COMPONENT, source, 'shortcut-letter')).toEqual([])
  })
})

describe('mouse-drag-listener', () => {
  it('flags a mousemove listener on the document, the window or an element', () => {
    const source = [
      "document.addEventListener('mousemove', onMove)",
      'window.addEventListener("mousemove", onMove, { passive: true })',
      'el.current?.addEventListener(`mousemove`, onMove)',
    ].join('\n')
    expect(lines(COMPONENT, source, 'mouse-drag-listener')).toEqual([1, 2, 3])
    expect(
      hits('packages/emcn/src/components/slider/slider.tsx', source, 'mouse-drag-listener')
    ).toHaveLength(3)
  })

  it('leaves pointer listeners, removals, a lone mouseup, and tests and scripts alone', () => {
    const source = [
      "document.addEventListener('pointermove', onMove)",
      "document.removeEventListener('mousemove', onMove)",
      "window.addEventListener('mouseup', onShiftRelease)",
    ].join('\n')
    expect(hits(COMPONENT, source, 'mouse-drag-listener')).toEqual([])
    const move = "document.addEventListener('mousemove', onMove)"
    expect(hits('apps/sim/app/row.test.tsx', move, 'mouse-drag-listener')).toEqual([])
    expect(hits('apps/sim/scripts/test-extension-e2e.ts', move, 'mouse-drag-listener')).toEqual([])
  })
})

describe('ime-key-guard', () => {
  it('flags a hand-written composition test on a key event', () => {
    const source = [
      'const a = (e) => { if (e.nativeEvent.isComposing) return }',
      'const b = (e) => { if (e.isComposing || e.keyCode === 229) return }',
      'const c = (event) => !event.isComposing && event.keyCode !== 229',
      'const d = (props) => props.event.isComposing',
    ].join('\n')
    expect(lines(COMPONENT, source, 'ime-key-guard')).toEqual([1, 2, 2, 3, 3, 4])
    expect(
      hits('packages/emcn/src/components/tag-input/tag-input.tsx', source, 'ime-key-guard')
    ).toHaveLength(6)
    expect(hits('apps/sim/hooks/use-inline-rename.ts', source, 'ime-key-guard')).toHaveLength(6)
  })

  it('leaves the helper itself, an input event, other key codes and tests alone', () => {
    const source = 'const a = (e) => { if (e.isComposing || e.keyCode === 229) return }'
    expect(hits('packages/emcn/src/lib/keyboard.ts', source, 'ime-key-guard')).toEqual([])
    expect(hits('apps/sim/app/row.test.tsx', source, 'ime-key-guard')).toEqual([])
    const other = [
      'const a = (e) => isImeKeyEvent(e)',
      'const b = (n) => n instanceof InputEvent && (n.isComposing || n.inputType === "x")',
      'const c = (e) => e.keyCode === 13',
    ].join('\n')
    expect(hits(COMPONENT, other, 'ime-key-guard')).toEqual([])
  })
})

describe('active-aria-current', () => {
  const NAV = 'apps/sim/app/workspace/[workspaceId]/w/components/sidebar/components/nav.tsx'

  it('flags an active ChipLink or Link that never sets aria-current', () => {
    const source = [
      'const a = <ChipLink href={href} active={active} {...props} />',
      'const b = <Link href={href} active>Logs</Link>',
    ].join('\n')
    expect(lines(NAV, source, 'active-aria-current')).toEqual([1, 2])
    expect(
      hits('packages/emcn/src/components/chip-tabs/chip-tabs.tsx', source, 'active-aria-current')
    ).toHaveLength(2)
  })

  it('leaves a link with aria-current, active={false}, other elements and tests alone', () => {
    const source = [
      "const a = <ChipLink href={href} active={active} aria-current={active ? 'page' : undefined} />",
      'const b = <ChipLink href={href} active={false} />',
      'const c = <Chip active={selected} onClick={select} />',
      'const d = <SidebarNavChip item={item} active={active} />',
    ].join('\n')
    expect(hits(NAV, source, 'active-aria-current')).toEqual([])
    const bare = 'const a = <ChipLink href={href} active />'
    expect(
      hits('apps/sim/app/workspace/[workspaceId]/w/nav.test.tsx', bare, 'active-aria-current')
    ).toEqual([])
  })
})
