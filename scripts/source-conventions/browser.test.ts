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

  it('reads navigator through window, globalThis and self', () => {
    const source = [
      'await window.navigator.clipboard.writeText(id)',
      'await globalThis.navigator.clipboard.write([item])',
      'await self.navigator?.clipboard.writeText(id)',
      'await frame.navigator.clipboard.writeText(id)',
    ].join('\n')
    expect(lines('apps/sim/components/ui/copy.tsx', source, 'clipboard-direct')).toEqual([1, 2, 3])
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
  it('flags registering a find highlight outside the find bar, however its name is written', () => {
    const source = [
      "CSS.highlights.set('chat-find', matches)",
      "const NAME = 'document-find'",
      'CSS.highlights.set(NAME, all)',
      'CSS.highlights.set(`${surface}-find-active`, current)',
    ].join('\n')
    expect(
      lines(
        'apps/sim/app/workspace/[workspaceId]/home/components/chat/use-find.ts',
        source,
        'find-highlight'
      )
    ).toEqual([1, 3, 4])
  })

  it('leaves highlights that are not a find alone', () => {
    const source = [
      "CSS.highlights.set('code-syntax', tokens)",
      "const MENTION = 'mention'",
      'CSS.highlights.set(MENTION, mentions)',
      'CSS.highlights.set(`${kind}-diff`, changes)',
      'CSS.highlights.set(name, ranges)',
    ].join('\n')
    expect(hits('apps/sim/components/ui/editor.ts', source, 'find-highlight')).toEqual([])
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

describe('render-browser-global', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/home/components/most-visited.tsx'

  it('flags a hook initializer that reads a browser global while rendering', () => {
    const source = [
      'function MostVisited() {',
      '  const [isNewTab] = useState(() => new URLSearchParams(window.location.hash.slice(1)).has("new"))',
      '  const width = useRef(window.innerWidth)',
      '  const theme = useMemo(() => localStorage.getItem("theme"), [])',
      '  const [state] = React.useReducer(reducer, null, () => ({ online: navigator.onLine }))',
      '}',
    ].join('\n')
    expect(lines(COMPONENT, source, 'render-browser-global')).toEqual([2, 3, 4, 5])
  })

  it('leaves effects, handlers, typeof-guarded and external-store reads alone', () => {
    const source = [
      'function MostVisited() {',
      '  const [hash, setHash] = useState("")',
      '  useEffect(() => setHash(window.location.hash), [])',
      '  const onClick = () => window.open(url)',
      '  const [wide] = useState(() => typeof window !== "undefined" && window.innerWidth > 800)',
      '  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true)',
      '  const read = useMemo(() => () => document.title, [])',
      '  const opener = useRef(() => window.focus())',
      '  const [location] = useState(() => initialLocation)',
      '  const node = useRef<typeof window | null>(null)',
      '}',
    ].join('\n')
    expect(hits(COMPONENT, source, 'render-browser-global')).toEqual([])
    const local =
      'const location = usePathname()\nconst [path] = useState(() => location.split("/"))'
    expect(hits(COMPONENT, local, 'render-browser-global')).toEqual([])
    const flagged = 'const [a] = useState(() => window.name)'
    expect(hits('apps/sim/app/page.test.tsx', flagged, 'render-browser-global')).toEqual([])
    expect(hits('apps/sim/scripts/fixtures/page.tsx', flagged, 'render-browser-global')).toEqual([])
  })
})

describe('static-external-store', () => {
  const HOOK = 'apps/sim/hooks/use-can-go-back.ts'

  it('flags useSyncExternalStore with a subscribe that subscribes to nothing', () => {
    const source = [
      'const subscribe = () => () => {}',
      'function subscribeToNothing() { return () => {} }',
      'export function useA() { return useSyncExternalStore(subscribe, read, () => false) }',
      'export function useB() { return React.useSyncExternalStore(subscribeToNothing, read, () => false) }',
      'export function useC() { return useSyncExternalStore(() => () => {}, read, () => false) }',
    ].join('\n')
    expect(lines(HOOK, source, 'static-external-store')).toEqual([3, 4, 5])
  })

  it('leaves real subscriptions, useHydrated itself and tests alone', () => {
    const source = [
      'const subscribe = (onChange) => { window.addEventListener("online", onChange); return () => window.removeEventListener("online", onChange) }',
      'export function useOnline() { return useSyncExternalStore(subscribe, () => navigator.onLine, () => true) }',
      'export function useStore() { return useSyncExternalStore(store.subscribe, store.get, store.get) }',
    ].join('\n')
    expect(hits(HOOK, source, 'static-external-store')).toEqual([])
    const empty =
      'const subscribeToNothing = () => () => {}\nexport function useHydrated() { return useSyncExternalStore(subscribeToNothing, () => true, () => false) }'
    expect(hits('apps/sim/hooks/use-hydrated.ts', empty, 'static-external-store')).toEqual([])
    expect(hits('apps/sim/hooks/use-x.test.ts', empty, 'static-external-store')).toEqual([])
  })
})

describe('smooth-scroll', () => {
  it('flags a literal smooth scroll behavior in the app and the packages', () => {
    const source = [
      "el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })",
      'container.scrollTo({ top: 0, behavior: "smooth" })',
      'window.scrollBy({ behavior: `smooth`, top: 40 })',
    ].join('\n')
    expect(
      lines('apps/sim/app/workspace/[workspaceId]/w/list.tsx', source, 'smooth-scroll')
    ).toEqual([1, 2, 3])
    expect(
      lines('packages/emcn/src/components/combobox/combobox.tsx', source, 'smooth-scroll')
    ).toHaveLength(3)
  })

  it('leaves the helper, a computed behavior, an instant scroll, comments and tests alone', () => {
    const source = [
      "el.scrollIntoView({ behavior: smoothScrollBehavior(), block: 'nearest' })",
      "el.scrollIntoView({ behavior: 'auto' })",
      "const scrollOptions = { smooth: 'behavior' }",
      "// behavior: 'smooth' overrides the reduced-motion rule",
    ].join('\n')
    expect(hits('apps/sim/app/workspace/list.tsx', source, 'smooth-scroll')).toEqual([])
    const literal = "el.scrollIntoView({ behavior: 'smooth' })"
    expect(hits('apps/sim/app/workspace/list.test.tsx', literal, 'smooth-scroll')).toEqual([])
  })
})

describe('viewport-motion', () => {
  const CANVAS = 'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/workflow.tsx'

  it('flags a React Flow camera tween that ignores reduced motion, a shorthand duration included', () => {
    const source = [
      'fitView({ padding: 0.1, duration: 200 })',
      'reactFlowInstance.setCenter(x, y, { zoom, duration: FOCUS_MS })',
      'instance.setViewport({ x, y, zoom }, { duration })',
      'void zoomIn({ duration: 150 })',
    ].join('\n')
    expect(lines(CANVAS, source, 'viewport-motion')).toEqual([1, 2, 3, 4])
    expect(
      lines('packages/workflow-renderer/src/canvas.tsx', source, 'viewport-motion')
    ).toHaveLength(4)
  })

  it('leaves a reduced-motion duration, an instant move, a wrapper, other calls and tests alone', () => {
    const source = [
      'fitView({ padding: 0.1, duration: prefersReducedMotion() ? 0 : 200 })',
      'setViewport(next, { duration: reducedMotion ? 0 : 300 })',
      'setCenter(x, y, { zoom, duration: 0 })',
      'fitView({ padding: 0.1 })',
      'fitViewToBounds({ nodes, duration: 600 })',
      'toast({ message, duration: 5000 })',
      'setViewport(next, options)',
    ].join('\n')
    expect(hits(CANVAS, source, 'viewport-motion')).toEqual([])
    const tween = 'fitView({ duration: 200 })'
    expect(hits('apps/sim/app/workspace/workflow.test.tsx', tween, 'viewport-motion')).toEqual([])
  })
})
