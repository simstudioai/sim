/**
 * Browser APIs that a shared helper owns: the page-blocking dialogs, the clipboard, saving a blob
 * as a file, and find's CSS highlights. The helper handles what a direct call gets wrong (theme,
 * Safari's deferred clipboard path, revoking the object URL, a newer find's highlights). Also
 * browser globals read while rendering, which the server render does not have. Tests are not
 * read.
 *
 * - `native-dialog` (`sim-styling.md` "The sanctioned forms"): `window.confirm/alert/prompt(…)`
 *   (also through `globalThis` or `self`), or a bare `confirm(…)`/`alert(…)`/`prompt(…)` in a file
 *   that binds no such name, anywhere in `apps/sim` outside `scripts/`, and in emcn. A mutation
 *   named `confirm` is a local binding and is not counted.
 * - `clipboard-direct` (`sim-styling.md` "The sanctioned forms"): an `apps/sim` module (outside
 *   `scripts/`) writes with `navigator.clipboard.writeText`/`write` (or through
 *   `window.navigator` / `globalThis.navigator`) instead of emcn's
 *   `writeTextToClipboard` / `useCopyToClipboard`, which own the Safari deferred-content path and
 *   the fallback. Reading (`readText`) is not counted.
 * - `blob-download` (`sim-components.md`): an `apps/sim` module other than
 *   `lib/uploads/client/download.ts` that calls `URL.createObjectURL` and also sets a download on
 *   an anchor (`a.download = …`, or a JSX `download` attribute). `saveBlob` is the one way a blob
 *   becomes a saved file: it attaches the anchor and revokes the URL after the download starts. A
 *   module that only previews an object URL sets no download and is not counted.
 * - `find-highlight`: an `apps/sim` module outside the find bar
 *   (`app/workspace/[workspaceId]/components/find-bar/`) registers a find's CSS highlight with
 *   `CSS.highlights.set(…)`: one named `<surface>-find` or `<surface>-find-active`, written as a
 *   string, a template or a same-file `const`. `registerFindHighlights` registers a find's pair and
 *   removes it only while it is still the registered one, so a newer search's highlights survive
 *   an older cleanup. Other highlights (syntax, mentions) are not counted.
 * - `render-browser-global`: a `useState`, `useRef`, `useMemo` or `useReducer` initializer in
 *   `apps/sim` (outside `scripts/`) or emcn that reads `window`, `document`, `navigator`,
 *   `localStorage`, `sessionStorage`, `matchMedia` or `location` in its own body. The initializer
 *   runs during the server render, where those names do not exist, so the page throws. Reads
 *   inside a nested function (a handler the initializer returns), an initializer that also tests
 *   `typeof window` (or another of those names), and a file that binds the name itself are not
 *   counted.
 * - `static-external-store`: an `apps/sim` or emcn `useSyncExternalStore` whose subscribe
 *   subscribes to nothing (`() => () => {}`, inline or a same-file function). That is a browser
 *   value read once hydrated, which `useHydrated() && read()` (`@/hooks/use-hydrated`) already
 *   says; `use-hydrated.ts` itself is not counted.
 * - `smooth-scroll` (`sim-styling.md` "Tailwind" 5): an object property `behavior: 'smooth'` in
 *   any `apps/*` or `packages/*` module. An explicit smooth behavior overrides the global
 *   reduced-motion `scroll-behavior` rule, so the scroll animates for someone who asked it not to.
 *   A scroll after a keypress passes no behavior (instant); any other takes
 *   `smoothScrollBehavior()` from `@sim/emcn`. A computed behavior is not counted.
 * - `viewport-motion` (`sim-styling.md` "Tailwind" 5): a React Flow camera call (`fitView`,
 *   `fitBounds`, `setViewport`, `setCenter`, `zoomTo`, `zoomIn`, `zoomOut`) in any `apps/*` or
 *   `packages/*` module whose inline options set a `duration` other than `0` that reads no
 *   reduced-motion name (`prefersReducedMotion()`, a `reducedMotion` flag). React Flow tweens the
 *   camera in JavaScript, where the global reduced-motion CSS cannot reach, so the canvas glides
 *   for someone who asked it not to. Options built elsewhere and a project wrapper's own calls
 *   (`fitViewToBounds`, whose `setViewport` inside is read) are not counted.
 */
import {
  type Check,
  FUNCTION_NODES,
  isCallExpression,
  isMemberExpression,
  jsxAttributeName,
  lineOf,
  type Node,
  propertyKeyName,
  type RuleSet,
  stringValue,
  unwrap,
  type Violation as SourceViolation,
  walk,
} from './core'

const FIXES = {
  'native-dialog':
    'Ask through emcn `ChipConfirmModal` (a confirm), `ChipModal` (a typed answer) or a toast (a notice); the browser\'s `confirm`/`alert`/`prompt` block the page and ignore the theme (.claude/rules/sim-styling.md "The sanctioned forms").',
  'clipboard-direct':
    'Write through `writeTextToClipboard` (or `useCopyToClipboard`) from `@sim/emcn`, which handles the deferred-content Safari path and the HTTP fallback; for a copy with a toast, `copyWithToast` in `…/components/row-actions` (.claude/rules/sim-styling.md "The sanctioned forms").',
  'blob-download':
    'Save the blob with `saveBlob(blob, fileName)` from `@/lib/uploads/client/download`, which attaches the anchor and revokes the object URL after the download starts; never build the anchor by hand (.claude/rules/sim-components.md).',
  'find-highlight':
    'Register find highlights with `registerFindHighlights(name)` from `@/app/workspace/[workspaceId]/components/find-bar`, and call its `dispose` in the effect cleanup.',
  'static-external-store':
    'Read a browser value that never changes after load as `useHydrated() && read()` (`@/hooks/use-hydrated`), not a `useSyncExternalStore` with a subscribe that subscribes to nothing.',
  'smooth-scroll':
    'A scroll that follows a keypress (arrowing through a list) passes no `behavior`, so it lands at once; any other smooth scroll takes `behavior: smoothScrollBehavior()` from `@sim/emcn`, which is instant under reduced motion (.claude/rules/sim-styling.md "Tailwind" 5).',
  'viewport-motion':
    "Drop the camera tween under reduced motion: `duration: prefersReducedMotion() ? 0 : ms` (`prefersReducedMotion` from `@sim/emcn`). React Flow animates the viewport in JavaScript, which the global reduced-motion CSS cannot stop (.claude/rules/sim-styling.md \"Tailwind\" 5).",
  'render-browser-global':
    'For a browser value that never changes after load, read it as `useHydrated() && read()` (`@/hooks/use-hydrated`): false on the server and during hydration, the browser value after. For one that changes, subscribe with `useSyncExternalStore(subscribe, read, () => serverValue)`, whose server snapshot keeps the server render and hydration in step. A hook initializer runs during the server render, where `window` and `document` do not exist, so the page throws.',
}

type BrowserRule = keyof typeof FIXES
type Violation = SourceViolation<BrowserRule>

/** `navigator`, or `window.navigator` / `globalThis.navigator` / `self.navigator`. */
function isNavigator(node: Node | undefined): boolean {
  if (node?.type === 'Identifier') return node.name === 'navigator'
  if (!node || !isMemberExpression(node) || node.computed) return false
  const owner = unwrap(node.object as Node)
  return (
    (node.property as Node).name === 'navigator' &&
    owner?.type === 'Identifier' &&
    ['window', 'globalThis', 'self'].includes(owner.name as string)
  )
}

function findDirectClipboardWrites(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isMemberExpression(node) || node.computed) return
    const method = (node.property as Node).name
    if (method !== 'writeText' && method !== 'write') return
    const object = unwrap(node.object as Node)
    if (
      object &&
      isMemberExpression(object) &&
      !object.computed &&
      isNavigator(unwrap(object.object as Node)) &&
      (object.property as Node).name === 'clipboard'
    ) {
      violations.push({
        rule: 'clipboard-direct',
        file,
        line: lineOf(node),
        detail: `clipboard.${method}`,
      })
    }
  })
  return violations
}

/**
 * Every name the file binds anywhere (imports, declarations, parameters, catch clauses). It
 * over-counts (an object pattern's keys too), which only ever spares a call from a finding.
 */
function boundNames(program: Node): Set<string> {
  const names = new Set<string>()
  const collect = (pattern: unknown) =>
    walk(pattern, (node) => {
      if (node.type === 'Identifier') names.add(node.name as string)
    })
  walk(program, (node) => {
    if (node.type === 'VariableDeclarator') collect(node.id)
    else if (node.type === 'CatchClause') collect(node.param)
    else if (FUNCTION_NODES.has(node.type)) {
      collect(node.params)
      if (node.id) collect(node.id)
    } else if (
      node.type === 'ImportSpecifier' ||
      node.type === 'ImportDefaultSpecifier' ||
      node.type === 'ImportNamespaceSpecifier'
    ) {
      collect(node.local)
    } else if (node.type === 'ClassDeclaration' && node.id) collect(node.id)
  })
  return names
}

const NATIVE_DIALOGS = new Set(['alert', 'confirm', 'prompt'])

const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self'])

/** `window.confirm(…)`, `alert(…)` and the other browser dialogs, unless the file binds the name. */
function findNativeDialogs(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  let bound: Set<string> | undefined
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const callee = unwrap(node.callee as Node)
    if (!callee) return
    let name: string | undefined
    if (callee.type === 'Identifier' && NATIVE_DIALOGS.has(callee.name as string)) {
      bound ??= boundNames(program)
      if (!bound.has(callee.name as string)) name = callee.name as string
    } else if (isMemberExpression(callee) && !callee.computed) {
      const object = unwrap(callee.object as Node)
      const method = (callee.property as Node).name as string
      if (
        object?.type === 'Identifier' &&
        GLOBAL_OBJECTS.has(object.name as string) &&
        NATIVE_DIALOGS.has(method)
      ) {
        name = `${object.name}.${method}`
      }
    }
    if (name) violations.push({ rule: 'native-dialog', file, line: lineOf(node), detail: name })
  })
  return violations
}

/** The one module that turns a `Blob` into a saved file. */
const BLOB_DOWNLOAD_HELPER = 'apps/sim/lib/uploads/client/download.ts'

/**
 * A file that makes an object URL and also points a download at something: an anchor's
 * `.download =` or a JSX `download` attribute. An object URL used only to preview (an `<img>`
 * source) is not counted.
 */
function findBlobDownloads(file: string, program: Node): Violation[] {
  let objectUrl: Node | undefined
  const downloads: Node[] = []
  walk(program, (node) => {
    if (
      isMemberExpression(node) &&
      !node.computed &&
      (node.object as Node).type === 'Identifier' &&
      (node.object as Node).name === 'URL' &&
      (node.property as Node).name === 'createObjectURL'
    ) {
      objectUrl ??= node
    } else if (node.type === 'AssignmentExpression') {
      const target = node.left as Node
      if (
        isMemberExpression(target) &&
        !target.computed &&
        (target.property as Node).name === 'download'
      ) {
        downloads.push(node)
      }
    } else if (node.type === 'JSXAttribute' && jsxAttributeName(node) === 'download') {
      downloads.push(node)
    }
  })
  if (!objectUrl) return []
  return downloads.map((node) => ({
    rule: 'blob-download',
    file,
    line: lineOf(node),
    detail: 'object URL download',
  }))
}

/** The folder that owns find's CSS highlights. */
const FIND_BAR = 'apps/sim/app/workspace/[workspaceId]/components/find-bar/'

/**
 * A find highlight's name: `registerFindHighlights(name)` registers `name` and `${name}-active`,
 * and every find names its pair `<surface>-find` (`document-find`, `chat-find`).
 */
const FIND_HIGHLIGHT_NAME = /(?:^|-)find(?:-active)?$/

/**
 * The static text of a highlight name: a string, a template's literal chunks (`${surface}-find`),
 * or a same-file `const` holding either. Undefined when the name comes from elsewhere.
 */
function highlightName(node: Node | undefined, program: Node): string | undefined {
  const current = unwrap(node)
  if (current?.type === 'TemplateLiteral') {
    return (current.quasis as Node[])
      .map((quasi) => (quasi.value as { cooked: string }).cooked)
      .join('')
  }
  if (current?.type !== 'Identifier') return stringValue(current)
  let init: Node | undefined
  walk(program, (declarator) => {
    if (
      declarator.type === 'VariableDeclarator' &&
      (declarator.id as Node).type === 'Identifier' &&
      (declarator.id as Node).name === current.name
    ) {
      init = declarator.init as Node
    }
  })
  return init?.type === 'Identifier' ? undefined : highlightName(init, program)
}

/** `CSS.highlights.set('<surface>-find', …)`: registering a find's highlight by hand. */
function findHighlightRegistrations(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const callee = unwrap(node.callee as Node)
    if (!callee || !isMemberExpression(callee) || (callee.property as Node).name !== 'set') return
    const registry = unwrap(callee.object as Node)
    if (
      !registry ||
      !isMemberExpression(registry) ||
      (registry.object as Node).type !== 'Identifier' ||
      (registry.object as Node).name !== 'CSS' ||
      (registry.property as Node).name !== 'highlights'
    ) {
      return
    }
    const name = highlightName((node.arguments as Node[])[0], program)
    if (name === undefined || !FIND_HIGHLIGHT_NAME.test(name)) return
    violations.push({
      rule: 'find-highlight',
      file,
      line: lineOf(node),
      detail: `CSS.highlights.set('${name}')`,
    })
  })
  return violations
}

const RENDER_HOOKS = new Set(['useState', 'useRef', 'useMemo', 'useReducer'])

const BROWSER_GLOBALS = new Set([
  'window',
  'document',
  'navigator',
  'localStorage',
  'sessionStorage',
  'matchMedia',
  'location',
])

/** `useState`, or `React.useState`: the hook a call names, when it is one of {@link RENDER_HOOKS}. */
function renderHookName(callee: Node | undefined): string | undefined {
  const current = unwrap(callee)
  const name =
    current?.type === 'Identifier'
      ? current.name
      : current && isMemberExpression(current) && !current.computed
        ? (current.property as Node).name
        : undefined
  return typeof name === 'string' && RENDER_HOOKS.has(name) ? name : undefined
}

/**
 * What a hook call runs while rendering: `useState`'s and `useMemo`'s first argument (the body of
 * a function one), `useRef`'s value, and `useReducer`'s initial argument and `init` body.
 */
function renderTimeInitializers(hook: string, args: Node[]): Node[] {
  const bodyOf = (arg: Node | undefined) =>
    arg && FUNCTION_NODES.has(arg.type) ? (arg.body as Node) : arg
  if (hook === 'useRef') return args[0] ? [args[0]] : []
  if (hook === 'useReducer') return [args[1], bodyOf(args[2])].filter((arg): arg is Node => !!arg)
  const body = bodyOf(args[0])
  return body ? [body] : []
}

const TYPE_ONLY_KEYS = new Set(['typeAnnotation', 'typeParameters', 'typeArguments', 'returnType'])

/**
 * The browser globals an initializer reads as values in its own body (nested functions run later
 * and are not entered), or none when it also tests one with `typeof`.
 */
function browserGlobalReads(initializer: Node): Node[] {
  const reads: Node[] = []
  let guarded = false
  const visit = (node: unknown, parent: Node | undefined, key: string | undefined) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) visit(child, parent, key)
      return
    }
    const current = node as Node
    if (typeof current.type !== 'string') return
    if (FUNCTION_NODES.has(current.type)) return
    if (current.type === 'TSTypeQuery') return
    if (current.type === 'UnaryExpression' && current.operator === 'typeof') {
      const operand = unwrap(current.argument as Node)
      if (operand?.type === 'Identifier' && BROWSER_GLOBALS.has(operand.name as string)) {
        guarded = true
      }
    }
    if (
      current.type === 'Identifier' &&
      BROWSER_GLOBALS.has(current.name as string) &&
      !(key === 'property' && parent && isMemberExpression(parent) && !parent.computed) &&
      !(key === 'key' && parent?.type === 'ObjectProperty' && !parent.computed)
    ) {
      reads.push(current)
    }
    for (const [childKey, value] of Object.entries(current)) {
      if (
        childKey === 'loc' ||
        childKey === 'start' ||
        childKey === 'end' ||
        childKey === 'extra' ||
        TYPE_ONLY_KEYS.has(childKey)
      ) {
        continue
      }
      visit(value, current, childKey)
    }
  }
  visit(initializer, undefined, undefined)
  return guarded ? [] : reads
}

/** A hook initializer that reads a browser global during the render, the server's included. */
function findRenderBrowserGlobals(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  let bound: Set<string> | undefined
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const hook = renderHookName(node.callee as Node)
    if (!hook) return
    for (const initializer of renderTimeInitializers(hook, node.arguments as Node[])) {
      for (const read of browserGlobalReads(initializer)) {
        bound ??= boundNames(program)
        if (bound.has(read.name as string)) continue
        violations.push({
          rule: 'render-browser-global',
          file,
          line: lineOf(read),
          detail: `${hook} reads ${read.name}`,
        })
      }
    }
  })
  return violations
}

const USE_HYDRATED = 'apps/sim/hooks/use-hydrated.ts'

/** `() => () => {}` or `function () { return () => {} }`: a subscribe that subscribes to nothing. */
function subscribesToNothing(fn: Node | undefined): boolean {
  if (!fn || !FUNCTION_NODES.has(fn.type)) return false
  let returned = fn.body as Node | undefined
  if (returned?.type === 'BlockStatement') {
    const statements = returned.body as Node[]
    returned =
      statements.length === 1 && statements[0].type === 'ReturnStatement'
        ? (statements[0].argument as Node | undefined)
        : undefined
  }
  returned = unwrap(returned)
  if (!returned || !FUNCTION_NODES.has(returned.type)) return false
  const body = returned.body as Node
  return body.type === 'BlockStatement' && (body.body as Node[]).length === 0
}

/** Same-file functions (declared or `const`-bound) that subscribe to nothing, by name. */
function emptySubscribes(program: Node): Set<string> {
  const names = new Set<string>()
  walk(program, (node) => {
    if (node.type === 'FunctionDeclaration' && subscribesToNothing(node)) {
      const id = node.id as Node | undefined
      if (typeof id?.name === 'string') names.add(id.name)
    }
    if (node.type === 'VariableDeclarator' && subscribesToNothing(unwrap(node.init as Node))) {
      const id = node.id as Node
      if (id.type === 'Identifier') names.add(id.name as string)
    }
  })
  return names
}

/** A `useSyncExternalStore` whose subscribe subscribes to nothing: `useHydrated` in disguise. */
function findStaticExternalStores(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  let empty: Set<string> | undefined
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const callee = unwrap(node.callee as Node)
    const name =
      callee?.type === 'Identifier'
        ? callee.name
        : callee && isMemberExpression(callee) && !callee.computed
          ? (callee.property as Node).name
          : undefined
    if (name !== 'useSyncExternalStore') return
    const subscribe = unwrap((node.arguments as Node[])[0])
    empty ??= emptySubscribes(program)
    const static_ =
      subscribesToNothing(subscribe) ||
      (subscribe?.type === 'Identifier' && empty.has(subscribe.name as string))
    if (!static_) return
    violations.push({
      rule: 'static-external-store',
      file,
      line: lineOf(node),
      detail: 'useSyncExternalStore subscribes to nothing',
    })
  })
  return violations
}

/** Object properties `behavior: 'smooth'`, the scroll option that ignores reduced motion. */
function findSmoothScrolls(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'ObjectProperty' || propertyKeyName(node) !== 'behavior') return
    if (stringValue(unwrap(node.value as Node)) !== 'smooth') return
    violations.push({
      rule: 'smooth-scroll',
      file,
      line: lineOf(node),
      detail: "behavior: 'smooth'",
    })
  })
  return violations
}

/** React Flow's camera moves, which take a `duration` and tween in JavaScript. */
const VIEWPORT_CALLS = new Set([
  'fitView',
  'fitBounds',
  'setViewport',
  'setCenter',
  'zoomTo',
  'zoomIn',
  'zoomOut',
])

/** `prefersReducedMotion()`, `usePrefersReducedMotion()`, or a `reducedMotion` flag. */
const REDUCED_MOTION_NAME = /reducedmotion/i

/** A camera call whose inline `duration` animates even under reduced motion. */
function findViewportTweens(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const callee = unwrap(node.callee as Node)
    const name =
      callee?.type === 'Identifier'
        ? callee.name
        : callee && isMemberExpression(callee) && !callee.computed
          ? (callee.property as Node).name
          : undefined
    if (typeof name !== 'string' || !VIEWPORT_CALLS.has(name)) return
    for (const argument of node.arguments as Node[]) {
      const options = unwrap(argument)
      if (options?.type !== 'ObjectExpression') continue
      for (const property of options.properties as Node[]) {
        if (property.type !== 'ObjectProperty' || propertyKeyName(property) !== 'duration') continue
        const value = unwrap(property.value as Node)
        if (value?.type === 'NumericLiteral' && value.value === 0) continue
        let guarded = false
        walk(value, (current) => {
          if (current.type === 'Identifier' && REDUCED_MOTION_NAME.test(current.name as string)) {
            guarded = true
          }
        })
        if (guarded) continue
        violations.push({
          rule: 'viewport-motion',
          file,
          line: lineOf(property),
          detail: `${name} duration`,
        })
      }
    }
  })
  return violations
}

const CHECKS: Array<Check<BrowserRule>> = [
  {
    wants: (f) =>
      ((f.inSim && !f.path.startsWith('apps/sim/scripts/')) || f.chrome) &&
      !f.test &&
      /\b(?:alert|confirm|prompt)\s*\(/.test(f.source),
    find: (f, program) => findNativeDialogs(f.path, program),
  },
  {
    wants: (f) =>
      f.inSim &&
      !f.test &&
      !f.path.startsWith('apps/sim/scripts/') &&
      /navigator\??\.clipboard/.test(f.source),
    find: (f, program) => findDirectClipboardWrites(f.path, program),
  },
  {
    wants: (f) =>
      f.inSim &&
      !f.test &&
      f.path !== BLOB_DOWNLOAD_HELPER &&
      f.source.includes('createObjectURL') &&
      /\bdownload\b/.test(f.source),
    find: (f, program) => findBlobDownloads(f.path, program),
  },
  {
    wants: (f) =>
      f.inSim && !f.test && !f.path.startsWith(FIND_BAR) && f.source.includes('CSS.highlights'),
    find: (f, program) => findHighlightRegistrations(f.path, program),
  },
  {
    wants: (f) =>
      ((f.inSim && !f.path.startsWith('apps/sim/scripts/')) || f.chrome) &&
      !f.test &&
      /\buse(?:State|Ref|Memo|Reducer)\b/.test(f.source) &&
      /\b(?:window|document|navigator|localStorage|sessionStorage|matchMedia|location)\b/.test(
        f.source
      ),
    find: (f, program) => findRenderBrowserGlobals(f.path, program),
  },
  {
    wants: (f) =>
      ((f.inSim && !f.path.startsWith('apps/sim/scripts/')) || f.chrome) &&
      !f.test &&
      f.path !== USE_HYDRATED &&
      f.source.includes('useSyncExternalStore'),
    find: (f, program) => findStaticExternalStores(f.path, program),
  },
  {
    wants: (f) => !f.test && /\bbehavior\s*:\s*['"`]smooth/.test(f.source),
    find: (f, program) => findSmoothScrolls(f.path, program),
  },
  {
    wants: (f) =>
      !f.test &&
      /\bduration\b/.test(f.source) &&
      /\b(?:fitView|fitBounds|setViewport|setCenter|zoomTo|zoomIn|zoomOut)\s*\(/.test(f.source),
    find: (f, program) => findViewportTweens(f.path, program),
  },
]

export const BROWSER: RuleSet<BrowserRule> = { fixes: FIXES, checks: CHECKS }
