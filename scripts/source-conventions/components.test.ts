import { describe, expect, it } from 'vitest'
import { hits, lines } from './testing'

describe('inline-props', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/row.tsx'

  it('flags components and hooks typed with an inline object, however they are declared', () => {
    const source = [
      'export function Row({ id }: { id: string }) { return null }',
      'const Cell = ({ value }: { value: number }) => null',
      'export const Memo = memo(({ id }: { id: string }) => null)',
      'const Ref = forwardRef(function Ref(props: { id: string }, ref) { return null })',
      'export function useRowState({ id }: { id: string }) { return id }',
      'export default function Page({ params }: { params: Promise<{ id: string }> }) { return null }',
      'export function useRow({ id }: { id?: string } = {}) { return id }',
      'const Typed: React.FC<{ id: string }> = ({ id }) => null',
      'const Nested = memo(forwardRef(({ id }: { id: string }, ref) => null))',
      'const Generic = forwardRef<HTMLDivElement, { id: string }>(({ id }, ref) => null)',
      'const MemoGeneric = React.memo<{ id: string }>(({ id }) => null)',
    ].join('\n')
    expect(hits(COMPONENT, source, 'inline-props')).toEqual([
      'Row',
      'Cell',
      'Memo',
      'Ref',
      'useRowState',
      'Page',
      'useRow',
      'Typed',
      'Nested',
      'Generic',
      'MemoGeneric',
    ])
    expect(
      hits(COMPONENT, 'export default memo(({ id }: { id: string }) => null)', 'inline-props')
    ).toEqual(['Default'])
    // Alone in a file, so no other declaration form can be what admits it.
    expect(hits(COMPONENT, 'let Row = ({ id }: { id: string }) => null', 'inline-props')).toEqual([
      'Row',
    ])
    expect(
      hits(COMPONENT, 'const limit = 1, Row = ({ id }: { id: string }) => null', 'inline-props')
    ).toEqual(['Row'])
  })

  it('leaves named props, helpers, other params, other apps and tests alone', () => {
    const source = [
      'interface RowProps { id: string }',
      'export function Row({ id }: RowProps) { return null }',
      'type CellProps = { value: number }',
      'const Cell = ({ value }: CellProps) => null',
      'function formatRow(row: { id: string }) { return row.id }',
      'export function useRows(workspaceId: string, options?: { limit: number }) { return null }',
      'const handler = (event: { key: string }) => event.key',
      'const Named = forwardRef<HTMLDivElement, NamedProps>(({ id }, ref) => null)',
    ].join('\n')
    expect(hits(COMPONENT, source, 'inline-props')).toEqual([])
    const inline = 'export function Row({ id }: { id: string }) { return null }'
    expect(hits('apps/sim/lib/rows/format.ts', inline, 'inline-props')).toEqual([])
    expect(hits('apps/sim/app/workspace/row.test.tsx', inline, 'inline-props')).toEqual([])
    expect(hits('apps/desktop/src/renderer/row.tsx', inline, 'inline-props')).toEqual([])
  })
})

describe('native-title', () => {
  it('flags title= on a DOM element, in the app and in emcn', () => {
    const source = "const a = <div title={name}>{name}</div>\nconst b = <h2 title='x'>x</h2>"
    expect(hits('apps/sim/components/ui/row.tsx', source, 'native-title')).toEqual([
      '<div>',
      '<h2>',
    ])
    expect(hits('packages/emcn/src/components/x/x.tsx', source, 'native-title')).toHaveLength(2)
  })

  it('flags title= on the components that hand it to their DOM element', () => {
    const source = [
      "const a = <Chip title='Close'>x</Chip>",
      'const b = <ChipLink href={url} title={url}>{host}</ChipLink>',
      "const c = <Button aria-label='Close' title='Close' />",
      "const d = <Link href='/x' title='Open'>x</Link>",
    ].join('\n')
    expect(hits('apps/sim/components/ui/row.tsx', source, 'native-title')).toEqual([
      '<Chip>',
      '<ChipLink>',
      '<Button>',
      '<Link>',
    ])
  })

  it('leaves component props and elements whose title is their name alone', () => {
    const source = [
      "const a = <ChipModalHeader title='Delete key' />",
      "const b = <iframe title='Preview' src={src} />",
      "const c = <abbr title='Single sign-on'>SSO</abbr>",
      'const d = <svg><title>Logo</title></svg>',
    ].join('\n')
    expect(hits('apps/sim/components/ui/row.tsx', source, 'native-title')).toEqual([])
  })

  it("leaves an image's own title from the content alone, but not one the code writes", () => {
    const source = [
      'const a = <img src={src} title={attrs.title ?? undefined} />',
      "const b = <img src={src} title='Logo' />",
      'const c = <img src={src} title={`Image ${index}`} />',
      "const d = <img src={src} title={open ? 'Close' : attrs.title} />",
      'const e = <div title={attrs.title} />',
    ].join('\n')
    expect(lines('apps/sim/components/ui/row.tsx', source, 'native-title')).toEqual([2, 3, 4, 5])
  })
})

describe('icon-only-label', () => {
  const COMPONENT = 'apps/sim/components/ui/toolbar.tsx'

  it('flags icon-only buttons and chips with no accessible name', () => {
    const source = [
      "const a = <Button variant='quiet' size='icon'><X /></Button>",
      "const b = <Button size={'icon-sm'}><X /></Button>",
      'const c = <Chip iconOnly leftIcon={X} />',
      "const d = <ChipLink iconOnly href='/x' leftIcon={X} />",
      "const e = <Button size={compact ? 'icon-sm' : 'icon'}><X /></Button>",
    ].join('\n')
    expect(lines(COMPONENT, source, 'icon-only-label')).toEqual([1, 2, 3, 4, 5])
  })

  it('leaves labelled, spread, text-sized and iconOnly={false} controls alone', () => {
    const source = [
      "const a = <Button size='icon' aria-label='Close'><X /></Button>",
      "const b = <Button size='icon' {...props}><X /></Button>",
      "const c = <Button size='sm'>Save</Button>",
      'const d = <Chip iconOnly={false}>Save</Chip>',
      "const e = <Chip iconOnly aria-labelledby='x' leftIcon={X} />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'icon-only-label')).toEqual([])
  })
})

describe('tooltip-repeats-label', () => {
  const COMPONENT = 'apps/sim/components/ui/toolbar.tsx'
  const wrap = (control: string, content: string) =>
    `const a = <Tooltip.Root><Tooltip.Trigger asChild>${control}</Tooltip.Trigger><Tooltip.Content>${content}</Tooltip.Content></Tooltip.Root>`

  it("flags a Tooltip whose content repeats the wrapped control's literal aria-label", () => {
    const source = [
      wrap("<Button size='icon' aria-label='Close'><X /></Button>", 'Close'),
      wrap("<Chip iconOnly leftIcon={Copy} aria-label='Copy link' />", "{'Copy link'}"),
      wrap("<ChipLink iconOnly href='/x' leftIcon={X} aria-label={'Open'} />", ' Open '),
    ].join('\n')
    expect(hits(COMPONENT, source, 'tooltip-repeats-label')).toEqual(['Close', 'Copy link', 'Open'])
    expect(
      hits('packages/emcn/src/components/x/x.tsx', source, 'tooltip-repeats-label')
    ).toHaveLength(3)
  })

  it('leaves a Tooltip that says more, a computed label and other triggers alone', () => {
    const source = [
      wrap(
        "<Button size='icon' aria-label='Search'><X /></Button>",
        "Search <Tooltip.Shortcut keys='/' />"
      ),
      wrap("<Button size='icon' aria-label='Close'><X /></Button>", 'Close the panel'),
      wrap('<Chip aria-label={label} leftIcon={X} />', '{label}'),
      wrap("<button aria-label='Close'><X /></button>", 'Close'),
      wrap("<Button size='icon' aria-label='Close'><X /></Button>", '{tooltip}'),
    ].join('\n')
    expect(hits(COMPONENT, source, 'tooltip-repeats-label')).toEqual([])
  })
})

describe('checkbox-row', () => {
  const COMPONENT = 'apps/sim/components/ui/tags.tsx'

  it('flags a label that wraps a Checkbox, however deep', () => {
    const source = [
      "const a = <label htmlFor='x'><Checkbox id='x' />Tag</label>",
      "const b = <label><span><Checkbox id='y' /></span>Tag</label>",
    ].join('\n')
    expect(lines(COMPONENT, source, 'checkbox-row')).toEqual([1, 2])
  })

  it('flags a Checkbox whose id a Label or label in the same file points at', () => {
    const source = [
      "const a = <div><Checkbox id='x' /><Label htmlFor='x'>Tag</Label></div>",
      'const b = <div><Checkbox id={id} /><label htmlFor={id}>Tag</label></div>',
      'const c = <Checkbox id={`${block}-${option.id}`} />',
      'const d = <Label htmlFor={`${block}-${option.id}`}>Tag</Label>',
      "const e = <div><Checkbox id={'y'} /><Label htmlFor='y'>Tag</Label></div>",
    ].join('\n')
    expect(lines(COMPONENT, source, 'checkbox-row')).toEqual([1, 2, 3, 5])
  })

  it('leaves CheckboxRow, a label for another control, other ids and emcn alone', () => {
    const source = [
      "const a = <CheckboxRow id='x' checked>Tag</CheckboxRow>",
      "const b = <div><Switch id='s' /><Label htmlFor='s'>Sync</Label></div>",
      "const c = <label htmlFor='x'>Tag</label>",
      "const d = <div><Checkbox id='y' aria-label='Tag' /><Label htmlFor='z'>Other</Label></div>",
      'const e = <div><Checkbox id={`${a}-one`} /><Label htmlFor={`${a}-two`}>Two</Label></div>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'checkbox-row')).toEqual([])
    const emcn = "const a = <label htmlFor='x'><Checkbox id='x' />Tag</label>"
    expect(
      hits('packages/emcn/src/components/checkbox-row/checkbox-row.tsx', emcn, 'checkbox-row')
    ).toEqual([])
  })
})

describe('row-arrow', () => {
  const COMPONENT = 'apps/sim/app/o/[organizationId]/people/import-source.tsx'

  it('flags an ActivityRow that ends in an arrow, inline or bound to a name', () => {
    const source = [
      "const ARROW = <ArrowRight aria-hidden className='size-4' />",
      'const a = <ActivityRow title={name} textMetadata={ARROW} onOpen={open} />',
      'const b = <ActivityRow title={name} actions={<ChevronRight />} onOpen={open} />',
      'const c = <ActivityRow title={name} textMetadata={<ArrowUpRight />} />',
    ].join('\n')
    expect(hits(COMPONENT, source, 'row-arrow')).toEqual([
      'textMetadata={<ArrowRight>}',
      'actions={<ChevronRight>}',
      'textMetadata={<ArrowUpRight>}',
    ])
  })

  it('leaves text metadata, other actions and arrows outside an ActivityRow alone', () => {
    const source = [
      "const a = <ActivityRow title={name} textMetadata='Admin' onOpen={open} />",
      'const b = <ActivityRow title={name} actions={<RowActionsMenu actions={items} />} />',
      'const c = <Chip rightIcon={<ArrowRight />}>Next</Chip>',
      'const META = <span>3 members</span>',
      'const d = <ActivityRow title={name} textMetadata={META} />',
    ].join('\n')
    expect(hits(COMPONENT, source, 'row-arrow')).toEqual([])
  })
})

describe('modal-open-props', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/tables/[tableId]/components/row-modal.tsx'

  it('flags an isOpen prop in a file that renders a chip modal', () => {
    const source = [
      'interface RowModalProps { isOpen: boolean; onClose: () => void }',
      'type DeleteProps = { isOpen?: boolean }',
      'export function RowModal({ isOpen }: RowModalProps) { return <ChipModal open={isOpen} /> }',
    ].join('\n')
    expect(lines(COMPONENT, source, 'modal-open-props')).toEqual([1, 2])
  })

  it('leaves open/onOpenChange, and isOpen where no chip modal renders', () => {
    const open = [
      'interface RowModalProps { open: boolean; onOpenChange: (open: boolean) => void }',
      'export function RowModal({ open }: RowModalProps) { return <ChipConfirmModal open={open} /> }',
    ].join('\n')
    expect(hits(COMPONENT, open, 'modal-open-props')).toEqual([])
    const popover = [
      'interface MenuProps { isOpen: boolean }',
      'export function Menu({ isOpen }: MenuProps) { return <Popover open={isOpen} /> }',
    ].join('\n')
    expect(hits(COMPONENT, popover, 'modal-open-props')).toEqual([])
  })
})

describe('menu-width', () => {
  const COMPONENT = 'apps/sim/components/ui/menu.tsx'

  it('flags an arbitrary width or min-width on DropdownMenuContent', () => {
    const source = [
      "const a = <DropdownMenuContent className='w-[240px]' />",
      "const b = <DropdownMenuContent className={cn('min-w-[12rem]', wide && 'p-1')} />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'menu-width')).toEqual(['w-[240px]', 'min-w-[12rem]'])
  })

  it('leaves width=menu, a max width and other elements alone', () => {
    const source = [
      "const a = <DropdownMenuContent width='menu' className='max-w-[calc(100vw-24px)]' />",
      "const b = <PopoverContent className='w-[240px]' />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'menu-width')).toEqual([])
  })
})

describe('loading-state', () => {
  const COMPONENT = 'apps/sim/components/ui/list.tsx'

  it('flags pulse placeholders, skeleton elements and a bare Loading line', () => {
    const source = [
      "const a = <div className='h-4 w-24 animate-pulse rounded bg-[var(--surface-4)]' />",
      'const b = <TableSkeleton rows={3} />',
      'const c = <div className="text-sm">Loading tables…</div>',
      'const d = <p>Loading</p>',
    ].join('\n')
    expect(lines(COMPONENT, source, 'loading-state')).toEqual([1, 2, 3, 4])
  })

  it('leaves LoadingStatus, sr-only text and other copy alone', () => {
    const source = [
      'const a = <LoadingStatus>Loading tables…</LoadingStatus>',
      "const b = <span className='sr-only'>Loading</span>",
      "const c = <ResourceLoading label='Loading file…' />",
      'const d = <p>Loaded 3 tables</p>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'loading-state')).toEqual([])
  })
})

describe('alert-owner', () => {
  const COMPONENT = 'apps/sim/components/ui/remove-dialog.tsx'

  it('flags a hand-built alert in a dialog, on a page and on a component, however deep', () => {
    const source = [
      'const a = <ChipConfirmModal open>',
      "  <p role='alert' className='px-2 text-caption text-[var(--text-error)]'>{error}</p>",
      '</ChipConfirmModal>',
      'const b = <ChipModal open><ChipModalBody><div><span role="alert"',
      '  className={cn("text-[var(--text-error)]", wide && "px-4")}>{error}</span></div>',
      '</ChipModalBody></ChipModal>',
      "const c = <pre role={'alert'}>{error}</pre>",
      "const d = <section role='alert' aria-live='polite'><h2>Page failed</h2></section>",
    ].join('\n')
    expect(lines(COMPONENT, source, 'alert-owner')).toEqual([2, 4, 7, 8])
  })

  it('leaves the owning parts, other roles, auth pages and the owner module alone', () => {
    const source = [
      'const a = <ChipModal open><ChipModalError>{error}</ChipModalError></ChipModal>',
      'const b = <FieldError>{error}</FieldError>',
      "const c = <p role='status'>{notice}</p>",
    ].join('\n')
    const alert = "const a = <p role='alert'>{error}</p>"
    expect(hits(COMPONENT, source, 'alert-owner')).toEqual([])
    expect(
      hits(
        'apps/sim/app/(auth)/x.tsx',
        `import { AuthButton } from '@sim/auth-ui'\n${alert}`,
        'alert-owner'
      )
    ).toEqual([])
    expect(hits('apps/sim/components/resource-states/x.tsx', alert, 'alert-owner')).toEqual([])
  })
})

describe('hand-rolled-progress', () => {
  const COMPONENT = 'apps/sim/ee/organization-usage/components/usage-credits.tsx'

  it('flags a hand-built progress bar or meter, however its role is written', () => {
    const source = [
      "const a = <div role='progressbar' aria-valuenow={done}><div style={{ width }} /></div>",
      'const b = <span role="meter" aria-valuenow={used} />',
      "const c = <div role={'progressbar'} />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'hand-rolled-progress')).toEqual([
      "<div role='progressbar'>",
      "<span role='meter'>",
      "<div role='progressbar'>",
    ])
  })

  it('flags a shared Progress restyled past its size and tone', () => {
    const source = [
      "import { Progress } from '@/components/ui/progress'",
      "const a = <Progress value={p} className='h-2 w-full' indicatorClassName='bg-[var(--text-primary)]' />",
      "const b = <Progress value={p} className={cn('w-16', over && 'bg-[var(--text-error)]')} />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'hand-rolled-progress')).toEqual([
      '<Progress> indicatorClassName',
      '<Progress> h-2',
      '<Progress> bg-[var(--text-error)]',
    ])
    const other = "import { Progress } from './bar'\nconst a = <Progress className='h-2' />"
    expect(hits(COMPONENT, other, 'hand-rolled-progress')).toEqual([])
  })

  it('leaves the shared Progress, other roles and the indeterminate browser bar alone', () => {
    const source = [
      "import { Progress } from '@/components/ui/progress'",
      "const a = <Progress size='sm' tone='error' className='w-16 shrink-0' value={used} max={limit} />",
      "const b = <div role='status'>{notice}</div>",
    ].join('\n')
    expect(hits(COMPONENT, source, 'hand-rolled-progress')).toEqual([])
    const bar = "const a = <div role='progressbar' aria-label='Loading page' />"
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/components/browser-session/browser-loading-bar.tsx',
        bar,
        'hand-rolled-progress'
      )
    ).toEqual([])
  })
})

describe('chip-chrome', () => {
  const COMPONENT = 'apps/sim/components/ui/actions.tsx'
  const IMPORT = "import { Chip, ChipLink as Link } from '@sim/emcn'\n"

  it('flags a font weight or an outer margin on a chip, through an alias', () => {
    const source = [
      "const a = <Chip className='font-medium'>Save</Chip>",
      "const b = <Link href='/x' className={cn('mt-2', active && '-ml-2')}>Open</Link>",
    ].join('\n')
    expect(hits(COMPONENT, IMPORT + source, 'chip-chrome')).toEqual([
      '<Chip> font-medium',
      '<Link> mt-2',
      '<Link> -ml-2',
    ])
  })

  it('flags a hand-written pull-out on the row actions trigger', () => {
    const source = [
      "import { RowActionsTrigger } from '@sim/emcn'",
      "const a = <RowActionsTrigger aria-label='Actions for Key' className='-mr-1.25' />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'chip-chrome')).toEqual(['<RowActionsTrigger> -mr-1.25'])
  })

  it('leaves auto margins, padding, other components and an unimported Chip alone', () => {
    const source = [
      "const a = <Chip className='ml-auto justify-center'>Save</Chip>",
      "const b = <Badge className='font-medium mt-2'>New</Badge>",
    ].join('\n')
    expect(hits(COMPONENT, IMPORT + source, 'chip-chrome')).toEqual([])
    expect(hits(COMPONENT, "const a = <Chip className='mt-2' />", 'chip-chrome')).toEqual([])
    const other = "import Chip from './chip'\nconst a = <Chip className='mt-2' />"
    expect(hits(COMPONENT, other, 'chip-chrome')).toEqual([])
  })
})

describe('native-control', () => {
  const COMPONENT = 'apps/sim/components/ui/form.tsx'

  it('flags a native select and the input types emcn draws', () => {
    const source = [
      'const a = <select value={v}><option>a</option></select>',
      "const b = <input type='checkbox' checked={on} />",
      'const c = <input type={"date"} />',
      "const d = <input type='range' min={0} />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'native-control')).toEqual([
      '<select>',
      "<input type='checkbox'>",
      "<input type='date'>",
      "<input type='range'>",
    ])
  })

  it('leaves text and file inputs, emcn controls and emcn itself alone', () => {
    const source = [
      "const a = <input type='file' hidden />",
      "const b = <input type='text' />",
      'const c = <Checkbox checked={on} />',
    ].join('\n')
    expect(hits(COMPONENT, source, 'native-control')).toEqual([])
    expect(
      hits(
        'packages/emcn/src/components/checkbox/checkbox.tsx',
        "const a = <input type='checkbox' />",
        'native-control'
      )
    ).toEqual([])
  })
})

describe('hover-open', () => {
  const COMPONENT = 'apps/sim/components/ui/menu-trigger.tsx'

  it('flags an inline hover handler that opens something', () => {
    const source = [
      'const a = <div onMouseEnter={() => setMenuOpen(true)} />',
      'const b = <div onPointerEnter={() => { clear(); setOpen(true) }} />',
      'const c = <div onMouseOver={() => props.onOpenChange(true)} />',
    ].join('\n')
    expect(lines(COMPONENT, source, 'hover-open')).toEqual([1, 2, 3])
  })

  it('leaves closing, prefetching, click opens and named handlers alone', () => {
    const source = [
      'const a = <div onMouseEnter={() => prefetch(id)} />',
      'const b = <div onMouseLeave={() => setOpen(true)} />',
      'const c = <div onPointerEnter={() => setMenuOpen(false)} />',
      'const d = <div onClick={() => setOpen(true)} onMouseEnter={handleEnter} />',
    ].join('\n')
    expect(hits(COMPONENT, source, 'hover-open')).toEqual([])
  })
})

describe('action-icon', () => {
  const COMPONENT = 'apps/sim/components/ui/row-menu.tsx'
  const IMPORT = "import { Copy as CopyIcon, Pencil, Trash, X } from '@sim/emcn/icons'\n"

  it('flags a verb with another mark in a menu action, an icon prop and a menu row', () => {
    const source = [
      "const a = [{ label: 'Delete', icon: X, onSelect: remove }]",
      "const b = { label: 'Copy link', icon: CopyIcon, href: url }",
      'const c = <Chip leftIcon={Trash}>Rename</Chip>',
      'const d = <DropdownMenuItem onSelect={go}><Pencil />Download</DropdownMenuItem>',
    ].join('\n')
    expect(hits(COMPONENT, IMPORT + source, 'action-icon')).toEqual([
      "'Delete' with X → Trash",
      "'Copy link' with Copy → Link",
      "'Rename' with Trash → Pencil",
      "'Download' with Pencil → Download",
    ])
  })

  it('leaves the canonical marks, unmapped verbs, icon-only controls and non-commands alone', () => {
    const source = [
      "const a = [{ label: 'Delete', icon: Trash, onSelect: remove }]",
      "const b = { label: 'Remove from subflow', icon: LogOut, onSelect: remove }",
      "const c = <ToolbarButton icon={X} label='Delete row' onClick={remove} />",
      "const d = { label: 'Delete', icon: X }",
      "const e = { label: pinned ? 'Unpin' : 'Pin', icon: X, onSelect: pin }",
    ].join('\n')
    expect(hits(COMPONENT, IMPORT + source, 'action-icon')).toEqual([])
  })

  it('holds a place to its sidebar mark wherever a label and icon pair, command or not', () => {
    const source = [
      "const a = { type: 'file', label: 'Files', icon: File }",
      "const b = { label: 'Integrations', icon: Connections, href: '/integrations' }",
      "const c = { label: 'Files', icon: Files }",
    ].join('\n')
    expect(hits(COMPONENT, IMPORT + source, 'action-icon')).toEqual([
      "'Files' with File → Files",
      "'Integrations' with Connections → Integration",
    ])
  })

  it('holds Run and Resume to PlayOutline and Security to Lock, but not Run until block', () => {
    const source = [
      "import { Play, PlayOutline, ShieldCheck, Lock } from '@sim/emcn/icons'",
      "const a = { label: 'Run', icon: Play, onSelect: run }",
      "const b = { label: 'Resume execution', icon: Play, onSelect: resume }",
      "const c = { label: 'Security', icon: ShieldCheck, onSelect: open }",
      "const d = { label: 'Run until block', icon: Play, onSelect: run }",
      "const e = { label: 'Run from block', icon: PlayOutline, onSelect: run }",
      "const f = { label: 'Security', icon: Lock, onSelect: open }",
    ].join('\n')
    expect(hits(COMPONENT, source, 'action-icon')).toEqual([
      "'Run' with Play → PlayOutline",
      "'Resume execution' with Play → PlayOutline",
      "'Security' with ShieldCheck → Lock",
    ])
  })

  it('holds Actual size to its own mark, not the retry mark, and Fit to the Fit to view mark', () => {
    const source = [
      "import { RefreshCw, SelectAll, ZoomIn, ZoomOut, ZoomReset } from '@sim/emcn/icons'",
      'const a = <DropdownMenuItem onSelect={reset}><RefreshCw />Actual size</DropdownMenuItem>',
      'const b = <DropdownMenuItem onSelect={fit}><ZoomReset />Fit</DropdownMenuItem>',
      'const c = <DropdownMenuItem onSelect={zoomIn}><ZoomOut />Zoom in</DropdownMenuItem>',
      'const d = <DropdownMenuItem onSelect={reset}><ZoomReset />Actual size</DropdownMenuItem>',
      'const e = <DropdownMenuItem onSelect={fit}><SelectAll />Fit</DropdownMenuItem>',
      'const f = <DropdownMenuItem onSelect={zoomOut}><ZoomOut />Zoom out</DropdownMenuItem>',
      'const g = <DropdownMenuItem onSelect={zoomIn}><ZoomIn />Zoom in</DropdownMenuItem>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'action-icon')).toEqual([
      "'Actual size' with RefreshCw → ZoomReset",
      "'Fit' with ZoomReset → SelectAll",
      "'Zoom in' with ZoomOut → ZoomIn",
    ])
  })
})

describe('labelled-button', () => {
  const IMPORT = "import { Button } from '@sim/emcn'\n"

  it('flags a labelled emcn Button outside the canvas, at any size', () => {
    const source = [
      "const a = <Button variant='quiet' size='sm' onClick={go}>Replace</Button>",
      "const b = <Button variant='ghost'>Jump to error</Button>",
    ].join('\n')
    expect(
      lines('apps/sim/app/workspace/[workspaceId]/logs/x.tsx', IMPORT + source, 'labelled-button')
    ).toEqual([2, 3])
  })

  it('leaves icon buttons, inline text, spreads, other Buttons and the canvas alone', () => {
    const source = [
      "const a = <Button size='icon-sm' aria-label='Close'><X /></Button>",
      "const b = <Button iconPadding='sm' aria-label='Copy'><Copy /></Button>",
      "const c = <Button variant='ghost' className='h-5 p-0 text-caption'>{time}</Button>",
      'const d = <Button {...props}>Go</Button>',
      "const e = <Button size={compact ? 'icon-sm' : 'sm'}>Go</Button>",
    ].join('\n')
    expect(
      hits('apps/sim/app/workspace/[workspaceId]/logs/x.tsx', IMPORT + source, 'labelled-button')
    ).toEqual([])
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/logs/x.tsx',
        "import { Button } from '@/components/ui'\nconst a = <Button>Go</Button>",
        'labelled-button'
      )
    ).toEqual([])
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/x.tsx',
        `${IMPORT}const a = <Button>Go</Button>`,
        'labelled-button'
      )
    ).toEqual([])
  })
})

describe('destructive-item', () => {
  const COMPONENT = 'apps/sim/components/ui/row-menu.tsx'

  it('flags a Delete or Remove row that is not marked destructive', () => {
    const source = [
      'const a = <DropdownMenuItem onSelect={remove}>Delete</DropdownMenuItem>',
      "const b = <DropdownMenuItem variant={x ? 'default' : 'quiet'}>Remove member</DropdownMenuItem>",
      "const c = [{ label: 'Remove', icon: X, onSelect: remove }]",
    ].join('\n')
    expect(lines(COMPONENT, source, 'destructive-item')).toEqual([1, 2, 3])
  })

  it('leaves marked rows, computed variants, spread objects, Remove from and other labels alone', () => {
    const source = [
      "const a = <DropdownMenuItem variant='destructive'>Delete</DropdownMenuItem>",
      "const b = [{ label: 'Delete', icon: Trash, destructive: true, onSelect: remove }]",
      "const c = [{ label: 'Remove', variant: 'destructive', icon: X, onSelect: remove }]",
      "const d = { label: 'Delete', onSelect: remove, ...state }",
      "const e = { label: 'Delete', value: 'delete' }",
      'const f = <DropdownMenuItem>Rename</DropdownMenuItem>',
      'const g = <DropdownMenuItem variant={variant}>Delete</DropdownMenuItem>',
      "const h = [{ label: 'Remove from subflow', icon: LogOut, onSelect: detach }]",
      'const i = <DropdownMenuItem onSelect={detach}>Remove from folder</DropdownMenuItem>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'destructive-item')).toEqual([])
  })
})

describe('subview-key-literal', () => {
  const PAGE = 'apps/sim/ee/sso/components/sso-settings.tsx'

  it('flags a literal id or create key', () => {
    const source = [
      "const a = useSettingsSubview({ idParam: 'provider' })",
      'const b = useSettingsSubview({',
      '  idParam: providerIdParam.key,',
      '  createParam: `create-provider`,',
      '})',
    ].join('\n')
    expect(lines(PAGE, source, 'subview-key-literal')).toEqual([1, 4])
  })

  it('leaves search-params constants and tests alone', () => {
    const source = [
      'const a = useSettingsSubview({ idParam: ssoProviderIdParam.key })',
      'const b = useSettingsSubview({ idParam: GRANT_ID_PARAM, createParam: CREATE_GRANT_PARAM })',
    ].join('\n')
    expect(hits(PAGE, source, 'subview-key-literal')).toEqual([])
    expect(
      hits(
        'apps/sim/components/settings/use-settings-subview.test.tsx',
        "useSettingsSubview({ idParam: 'recordId' })",
        'subview-key-literal'
      )
    ).toEqual([])
  })
})

describe('legacy-field', () => {
  const source = "import { ChipInput, Combobox, Input, Textarea } from '@sim/emcn'"

  it('flags the legacy fields outside the canvas, in the app and the shells', () => {
    for (const file of [
      'apps/sim/app/workspace/[workspaceId]/settings/components/general/general.tsx',
      'apps/sim/ee/sso/components/sso-settings.tsx',
      'apps/extension/src/sidepanel.tsx',
    ]) {
      expect(hits(file, source, 'legacy-field')).toEqual(['Combobox', 'Input', 'Textarea'])
    }
  })

  it('leaves the canvas, its preview, other packages and same-named imports alone', () => {
    for (const file of [
      'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/variables/variables.tsx',
      'apps/sim/app/workspace/[workspaceId]/w/components/preview/components/preview-editor/preview-editor.tsx',
    ]) {
      expect(hits(file, source, 'legacy-field')).toEqual([])
    }
    expect(
      hits(
        'apps/sim/components/ui/field.tsx',
        "import { Input } from '@/components/ui/input'\nimport { ChipInput } from '@sim/emcn'",
        'legacy-field'
      )
    ).toEqual([])
  })
})

describe('auth-ui-alias', () => {
  it('flags an auth part bound under another name, anywhere', () => {
    const source = "import { AuthButton as Chip, AuthLinkButton, cn } from '@sim/auth-ui'"
    expect(hits('apps/sim/app/unsubscribe/unsubscribe.tsx', source, 'auth-ui-alias')).toEqual([
      'AuthButton as Chip',
    ])
    expect(hits('apps/desktop/src/renderer/offline/index.tsx', source, 'auth-ui-alias')).toEqual([
      'AuthButton as Chip',
    ])
  })

  it('leaves own names, namespaces and other packages alone', () => {
    const source = [
      "import { AuthButton, AuthLabel } from '@sim/auth-ui'",
      "import * as Auth from '@sim/auth-ui'",
      "import { Chip as EmcnChip } from '@sim/emcn'",
    ].join('\n')
    expect(hits('apps/sim/app/unsubscribe/unsubscribe.tsx', source, 'auth-ui-alias')).toEqual([])
  })
})

describe('offline-pause', () => {
  const source = [
    'const { hasEditRole, editPausedReason } = useUserPermissionsContext()',
    'const chip = <Chip disabled={Boolean(permissions.editPausedReason)} />',
    'const menu = <Menu editPausedReason={reason} />',
  ].join('\n')

  it('flags the paused reason on HTTP surfaces, tests included', () => {
    for (const file of [
      'apps/sim/app/workspace/[workspaceId]/tables/tables.tsx',
      'apps/sim/app/workspace/[workspaceId]/w/components/sidebar/sidebar.tsx',
      'apps/sim/app/workspace/[workspaceId]/w/page.tsx',
      'apps/sim/ee/workspace-forking/components/forks.test.tsx',
    ]) {
      expect(lines(file, source, 'offline-pause')).toEqual([1, 2, 3])
    }
  })

  it('flags connection-aware canEdit/canAdmin reads off the permissions context', () => {
    const reads = [
      'const a = useUserPermissionsContext().canEdit',
      'const { canEdit, hasEditRole } = useUserPermissionsContext()',
      'const show = userPermissions.canAdmin',
      'const perms = useUserPermissionsContext()',
      'const b = perms.canEdit',
      'const c = workspace.userPermissions?.canAdmin',
      'const { canAdmin } = perms',
    ].join('\n')
    const file = 'apps/sim/app/workspace/[workspaceId]/tables/tables.tsx'
    expect(lines(file, reads, 'offline-pause')).toEqual([1, 2, 3, 5, 6, 7])
  })

  it('follows userPermissions destructured under another name from the workspace context', () => {
    const reads = [
      'const { userPermissions: perms } = useWorkspacePermissionsContext()',
      'const a = perms.canEdit',
      'const b = perms.hasEditRole',
    ].join('\n')
    const file = 'apps/sim/app/workspace/[workspaceId]/tables/tables.tsx'
    expect(lines(file, reads, 'offline-pause')).toEqual([2])
  })

  it("flags the editor's deploy modal, whose tabs save over HTTP, but not the Deploy button", () => {
    const deploy =
      'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy'
    for (const file of [
      `${deploy}/components/deploy-modal/deploy-modal.tsx`,
      `${deploy}/components/deploy-modal/components/mcp/mcp.tsx`,
    ]) {
      expect(lines(file, source, 'offline-pause')).toEqual([1, 2, 3])
      expect(hits(file, 'const a = userPermissions.canEdit', 'offline-pause')).toHaveLength(1)
    }
    expect(hits(`${deploy}/deploy.tsx`, source, 'offline-pause')).toEqual([])
  })

  it('leaves role flags, renamed role destructures, other objects and tests alone', () => {
    const reads = [
      'const { hasAdminRole: canAdmin, hasEditRole } = useUserPermissionsContext()',
      'const ok = canAdmin && hasEditRole',
      'const other = item.canEdit',
      'const role = userPermissions.hasEditRole',
    ].join('\n')
    expect(
      hits('apps/sim/app/workspace/[workspaceId]/tables/tables.tsx', reads, 'offline-pause')
    ).toEqual([])
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/tables/tables.test.tsx',
        'const a = userPermissions.canEdit',
        'offline-pause'
      )
    ).toEqual([])
  })

  it('leaves the workflow editor and the permissions provider alone', () => {
    for (const file of [
      'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/panel/panel.tsx',
      'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/workflow.test.tsx',
      'apps/sim/app/workspace/[workspaceId]/providers/workspace-permissions-provider.tsx',
    ]) {
      expect(hits(file, source, 'offline-pause')).toEqual([])
      expect(hits(file, 'const a = userPermissions.canEdit', 'offline-pause')).toEqual([])
    }
  })
})

describe('gates open on every form their finder reads', () => {
  it('reads a conditional icon size on its own', () => {
    const source = "const e = <Button size={md ? 'icon' : 'icon-sm'}><X /></Button>"
    expect(lines('apps/sim/components/ui/toolbar.tsx', source, 'icon-only-label')).toEqual([1])
  })

  it('reads an aliased Chip or Button with no other trigger in the file', () => {
    const chip =
      "import { ChipLink as Link } from '@sim/emcn'\nconst a = <Link href='/x' className='mt-2'>Open</Link>"
    expect(hits('apps/sim/components/ui/actions.tsx', chip, 'chip-chrome')).toEqual(['<Link> mt-2'])
    const button =
      "import { Button as Action } from '@sim/emcn'\nconst a = <Action variant='ghost'>Jump to error</Action>"
    expect(
      lines('apps/sim/app/workspace/[workspaceId]/logs/x.tsx', button, 'labelled-button')
    ).toEqual([2])
  })
})

describe('action-icon retry chips', () => {
  const COMPONENT = 'apps/sim/components/ui/notice.tsx'
  const IMPORT = "import { Button, Chip, ChipLink } from '@sim/emcn'\n"

  it('flags a Try again or Retry control with no icon, literal or in a branch', () => {
    const source = [
      'const a = <Chip onClick={retry}>Try again</Chip>',
      "const b = <Chip onClick={retry}>{retrying ? 'Retrying…' : 'Try again'}</Chip>",
      "const c = <ChipLink href='/x'>Retry</ChipLink>",
      "const d = <Button variant='ghost' onClick={retry}>Retry</Button>",
    ].join('\n')
    expect(lines(COMPONENT, IMPORT + source, 'action-icon')).toEqual([2, 3, 4, 5])
    expect(hits(COMPONENT, IMPORT + source, 'action-icon')).toEqual([
      "'Try again' with no icon → leftIcon={RefreshCw}",
      "'Try again' with no icon → leftIcon={RefreshCw}",
      "'Retry' with no icon → leftIcon={RefreshCw}",
      "'Retry' with no icon → <RefreshCw /> child",
    ])
  })

  it('leaves a marked, spread or non-emcn retry and other labels alone', () => {
    const source = [
      'const a = <Chip leftIcon={RefreshCw} onClick={retry}>Try again</Chip>',
      'const b = <Chip {...retryProps}>Try again</Chip>',
      'const c = <AuthButton onClick={retry}>Try again</AuthButton>',
      'const d = <Chip onClick={go}>Refresh list</Chip>',
      "const e = <Chip leftIcon={kind === 'retry' ? RefreshCw : undefined}>Try again</Chip>",
    ].join('\n')
    expect(hits(COMPONENT, IMPORT + source, 'action-icon')).toEqual([])
  })

  it('flags a toast action labelled Try again or Retry with no icon', () => {
    const source = [
      "toast.error('x', { action: { label: 'Try again', onClick: retry } })",
      "toastError('x', e, { secondaryAction: { label: 'Retry', onClick: retry } })",
    ].join('\n')
    expect(lines(COMPONENT, source, 'action-icon')).toEqual([1, 2])
    expect(hits(COMPONENT, source, 'action-icon')).toEqual([
      "'Try again' with no icon → icon: RefreshCw",
      "'Retry' with no icon → icon: RefreshCw",
    ])
  })

  it('leaves a marked or spread toast action and other action labels alone', () => {
    const source = [
      "toast.error('x', { action: { label: 'Try again', icon: RefreshCw, onClick: retry } })",
      "toast.error('x', { action: { ...retryAction, label: 'Try again' } })",
      "toast.success('x', { action: { label: 'View', onClick: open } })",
    ].join('\n')
    expect(hits(COMPONENT, source, 'action-icon')).toEqual([])
  })
})

describe('button-edge', () => {
  const IMPORT = "import { Button } from '@sim/emcn'\n"
  const FILE = 'apps/sim/app/workspace/[workspaceId]/tables/[tableId]/row.tsx'

  it('flags a negative inline margin that pulls an emcn Button onto a content edge', () => {
    const source = [
      "const a = <Button variant='ghost' size='icon-sm' className='-mr-1 shrink-0' aria-label='Clear'><X /></Button>",
      "const b = <Button size='icon' className={cn('-my-1', '-ml-1.5')} aria-label='Back'><X /></Button>",
      "const c = <Button size='icon' className='md:-mx-2 -ms-1 -me-1' aria-label='More'><X /></Button>",
    ].join('\n')
    expect(hits(FILE, IMPORT + source, 'button-edge')).toEqual([
      '-mr-1',
      '-ml-1.5',
      'md:-mx-2',
      '-ms-1',
      '-me-1',
    ])
  })

  it('flags the same pull on every other control that takes edge', () => {
    const source = [
      "import { ChipDropdown, ChipDatePicker, RowActionsMenu } from '@sim/emcn'",
      "import { DateRangeFilter } from '@/app/workspace/[workspaceId]/components/date-range-filter/date-range-filter'",
      "import { SidebarRowAction } from '@/app/workspace/[workspaceId]/w/components/sidebar/components'",
      "const a = <ChipDropdown variant='ghost' className='-ml-2' />",
      "const b = <ChipDatePicker className='-ml-2' />",
      "const c = <RowActionsMenu className='-mr-2' />",
      "const d = <DateRangeFilter className='-ml-2' />",
      "const e = <SidebarRowAction className='-mr-1' />",
    ].join('\n')
    expect(hits(FILE, source, 'button-edge')).toEqual([
      '<ChipDropdown> -ml-2',
      '<ChipDatePicker> -ml-2',
      '<RowActionsMenu> -mr-2',
      '<DateRangeFilter> -ml-2',
      '<SidebarRowAction> -mr-1',
    ])
  })

  it('leaves edge on those controls, a local look-alike and RowActionsTrigger (chip-chrome) alone', () => {
    const source = [
      "import { ChipDropdown, RowActionsTrigger } from '@sim/emcn'",
      "import { ChipDatePicker } from './chip-date-picker'",
      "const a = <ChipDropdown variant='ghost' edge='start' className='-my-1' />",
      "const b = <ChipDatePicker className='-ml-2' />",
      "const c = <RowActionsTrigger className='-mr-2' />",
    ].join('\n')
    expect(hits(FILE, source, 'button-edge')).toEqual([])
  })

  it('leaves block margins, positive margins, the edge prop and other Buttons alone', () => {
    const source = [
      "const a = <Button size='icon' edge='end' className='-my-1' aria-label='Close'><X /></Button>",
      "const b = <Button size='icon-sm' className='ml-auto mr-2' aria-label='Close'><X /></Button>",
    ].join('\n')
    expect(hits(FILE, IMPORT + source, 'button-edge')).toEqual([])
    const other =
      "import { Button } from './button'\nconst a = <Button size='icon' className='-mr-1' />"
    expect(hits(FILE, other, 'button-edge')).toEqual([])
  })
})

describe('icon-button-resize', () => {
  const IMPORT = "import { Button } from '@sim/emcn'\n"
  const FILE = 'apps/sim/app/workspace/[workspaceId]/tables/[tableId]/row.tsx'

  it('flags a size, width or height class on an icon-sized emcn Button', () => {
    const source = [
      "const a = <Button variant='ghost' size='icon-sm' className='size-5' aria-label='Run row'><X /></Button>",
      "const b = <Button size='icon' className={cn('shrink-0', 'h-6 w-6')} aria-label='Close'><X /></Button>",
      "const c = <Button size={'icon-sm'} className='md:min-w-[20px]' aria-label='Close'><X /></Button>",
    ].join('\n')
    expect(hits(FILE, IMPORT + source, 'icon-button-resize')).toEqual([
      'size-5',
      'h-6',
      'w-6',
      'md:min-w-[20px]',
    ])
  })

  it('leaves other classes, other sizes and other Buttons alone', () => {
    const source = [
      "const a = <Button size='icon-sm' className='shrink-0' aria-label='Close'><X /></Button>",
      "const b = <Button size='icon' className='w-full-bleed h-auto' aria-label='Close'><X /></Button>",
      "const c = <Button variant='ghost' size='sm' className='h-5 p-0'>{time}</Button>",
      "const d = <Button size='icon-sm' className='max-md:pointer-coarse:size-11' aria-label='Close'><X /></Button>",
      "const e = <Button size='icon' className='max-sm:size-10 after:size-9' aria-label='More'><X /></Button>",
    ].join('\n')
    expect(hits(FILE, IMPORT + source, 'icon-button-resize')).toEqual([])
    const other =
      "import { Button } from './button'\nconst a = <Button size='icon' className='size-5' />"
    expect(hits(FILE, other, 'icon-button-resize')).toEqual([])
  })
})

describe('main-landmark', () => {
  it('flags a main, or role main, on a page the workspace chrome frames', () => {
    const source = [
      "const a = <main className='flex h-full'>{children}</main>",
      "const b = <div role='main'>{children}</div>",
    ].join('\n')
    expect(
      lines(
        'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/layout.tsx',
        source,
        'main-landmark'
      )
    ).toEqual([1, 2])
    expect(
      lines('apps/sim/app/o/[organizationId]/components/conversation.tsx', source, 'main-landmark')
    ).toEqual([1, 2])
    expect(
      lines(
        'apps/sim/app/o/[organizationId]/components/organization-conversation.tsx',
        source,
        'main-landmark'
      )
    ).toEqual([1, 2])
  })

  it('leaves the main owners, standalone pages and other elements alone', () => {
    const main = 'const a = <main>{children}</main>'
    for (const file of [
      'apps/sim/app/workspace/[workspaceId]/components/workspace-chrome/workspace-chrome.tsx',
      'apps/sim/app/workspace/[workspaceId]/components/workspace-access-denied.tsx',
      'apps/sim/app/o/[organizationId]/components/organization-access-denied.tsx',
      'apps/sim/app/o/[organizationId]/components/standalone-conversation-main.tsx',
      'apps/sim/app/extension/notice.tsx',
      'apps/sim/components/settings/standalone-settings-shell.tsx',
      'apps/sim/app/workspace/[workspaceId]/w/layout.test.tsx',
    ]) {
      expect(hits(file, main, 'main-landmark')).toEqual([])
    }
    const other = "const b = <MainPanel role='region'>{main}</MainPanel>"
    expect(
      hits('apps/sim/app/workspace/[workspaceId]/home/home.tsx', other, 'main-landmark')
    ).toEqual([])
  })
})
