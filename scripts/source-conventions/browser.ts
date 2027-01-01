/**
 * Browser APIs that a shared helper owns: the page-blocking dialogs, the clipboard, saving a blob
 * as a file, and find's CSS highlights. The helper handles what a direct call gets wrong (theme,
 * Safari's deferred clipboard path, revoking the object URL, a newer find's highlights). Tests are
 * not read.
 *
 * - `native-dialog` (`sim-styling.md` "The sanctioned forms"): `window.confirm/alert/prompt(…)`
 *   (also through `globalThis` or `self`), or a bare `confirm(…)`/`alert(…)`/`prompt(…)` in a file
 *   that binds no such name, anywhere in `apps/sim` outside `scripts/`, and in emcn. A mutation
 *   named `confirm` is a local binding and is not counted.
 * - `clipboard-direct` (`sim-styling.md` "The sanctioned forms"): an `apps/sim` module (outside
 *   `scripts/`) writes with `navigator.clipboard.writeText`/`write` instead of emcn's
 *   `writeTextToClipboard` / `useCopyToClipboard`, which own the Safari deferred-content path and
 *   the fallback. Reading (`readText`) is not counted.
 * - `blob-download` (`sim-components.md`): an `apps/sim` module other than
 *   `lib/uploads/client/download.ts` that calls `URL.createObjectURL` and also sets a download on
 *   an anchor (`a.download = …`, or a JSX `download` attribute). `saveBlob` is the one way a blob
 *   becomes a saved file: it attaches the anchor and revokes the URL after the download starts. A
 *   module that only previews an object URL sets no download and is not counted.
 * - `find-highlight`: an `apps/sim` module outside the find bar
 *   (`app/workspace/[workspaceId]/components/find-bar/`) registers a CSS highlight with
 *   `CSS.highlights.set(…)`. `registerFindHighlights` registers a find's pair and removes it only
 *   while it is still the registered one, so a newer search's highlights survive an older cleanup.
 */
import {
  type Check,
  FUNCTION_NODES,
  isCallExpression,
  isMemberExpression,
  jsxAttributeName,
  lineOf,
  type Node,
  type RuleSet,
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
}

type BrowserRule = keyof typeof FIXES
type Violation = SourceViolation<BrowserRule>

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
      (object.object as Node).type === 'Identifier' &&
      (object.object as Node).name === 'navigator' &&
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

/** `CSS.highlights.set(…)`: registering a highlight, which only the find bar does. */
function findHighlightRegistrations(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const callee = unwrap(node.callee as Node)
    if (!callee || !isMemberExpression(callee) || (callee.property as Node).name !== 'set') return
    const registry = unwrap(callee.object as Node)
    if (
      registry &&
      isMemberExpression(registry) &&
      (registry.object as Node).type === 'Identifier' &&
      (registry.object as Node).name === 'CSS' &&
      (registry.property as Node).name === 'highlights'
    ) {
      violations.push({
        rule: 'find-highlight',
        file,
        line: lineOf(node),
        detail: 'CSS.highlights.set',
      })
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
]

export const BROWSER: RuleSet<BrowserRule> = { fixes: FIXES, checks: CHECKS }
