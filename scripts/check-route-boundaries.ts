#!/usr/bin/env bun
/**
 * Keeps every app route's error and loading boundaries in the shape the product expects.
 *
 * Next.js renders the nearest `error.tsx` above a page that throws and the nearest `loading.tsx`
 * while it streams. A page without a boundary of its own falls through to the workspace's or the
 * organization's root "Something went wrong", which drops the page's own title and any way back;
 * a loader that returns `null` paints a blank page on every slow load. These rules hold the
 * routes under `apps/sim/app` to one shape:
 *
 * 1. `missing-error`: a rendering `page.tsx` under a {@link ROOTS} root has an `error.tsx` in its
 *    own folder or in an ancestor below the root. A page that only redirects (it calls `redirect`,
 *    `permanentRedirect` or `notFound` and renders no JSX) is skipped. {@link OWN_BOUNDARY} lists
 *    the routes that catch their own errors, each with its reason.
 * 2. `error-back`: an `error.tsx` in a dynamic record segment (`files/[fileId]`) passes its
 *    `ErrorState` a `backHref` to the list it came from, which renders the Back link. {@link NO_LIST}
 *    segments have no list to go back to.
 * 3. `error-title`: an `error.tsx`'s `ErrorState` title is `Couldn't load <lowercase noun>`; only a
 *    root says `Something went wrong`.
 * 4. `loading-null` (all of `apps/sim/app`): a `loading.tsx` never returns `null`. A loader beside
 *    a page that only redirects is fine: such a page (`/home`) awaits the session before it
 *    redirects, and the loader is what paints meanwhile.
 * 5. `loading-placeholder`: a `loading.tsx` under a root passes `searchPlaceholder` and
 *    `placeholder` as identifiers imported from the page's module, never literals, so the loader
 *    and the page cannot drift apart.
 * 6. `loading-back`: a `loading.tsx` under a root that paints a Back (a `backHref` prop, or a
 *    `ChipLink leftIcon={ArrowLeft}`) has an `error.tsx` in its own folder whose `ErrorState` takes a
 *    `backHref`, so a failure keeps the way back the loader showed.
 *
 * Fix the route, never this list: add the `error.tsx` (`ErrorState` from
 * `@/app/workspace/[workspaceId]/components/error`), render a `LoadingStatus` or the route's
 * resource fallback from the loader. There is no baseline.
 *
 * Usage: bun run check:route-boundaries
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  attributeNamed,
  jsxAttributeText,
  jsxElementName,
  type Node,
  parseSource,
  walk,
} from './source-conventions/core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const APP_DIR = 'apps/sim/app'

/** The roots whose own `error.tsx` is the generic "Something went wrong" fallback. */
const ROOTS = ['workspace/[workspaceId]', 'o/[organizationId]'] as const

/** Routes (relative to `apps/sim/app`) that catch their own errors, and why. */
const OWN_BOUNDARY: Record<string, string> = {
  'workspace/[workspaceId]/w':
    'the workflow landing: it reads only the workflow list and renders its own ResourceLoadError for that read',
  'workspace/[workspaceId]/w/[workflowId]':
    'the workflow editor: w/[workflowId]/layout.tsx mounts its own ErrorBoundary around the canvas',
}

/** Dynamic segments that are not a record in a list, so their error has nowhere to go back to. */
const NO_LIST = new Set(['[section]', '[chatId]'])

const ROOT_TITLE = 'Something went wrong'
const ERROR_TITLE = /^Couldn't load [a-z]/

const REDIRECTS = new Set(['redirect', 'permanentRedirect', 'notFound'])

export type RouteRule =
  | 'missing-error'
  | 'error-back'
  | 'error-title'
  | 'loading-null'
  | 'loading-placeholder'
  | 'loading-back'

export interface RouteViolation {
  rule: RouteRule
  /** The offending file, relative to `apps/sim/app`. */
  file: string
  detail: string
}

/** Every node of a parsed file that passes `test`. */
function collect(program: Node, test: (node: Node) => boolean): Node[] {
  const found: Node[] = []
  walk(program, (node) => {
    if (test(node)) found.push(node)
  })
  return found
}

function isJsx(node: Node): boolean {
  return node.type === 'JSXElement' || node.type === 'JSXFragment'
}

/** A page that renders nothing of its own: it only redirects or 404s. */
export function isRedirectOnly(program: Node): boolean {
  let redirects = false
  let renders = false
  walk(program, (node) => {
    if (isJsx(node)) renders = true
    if (node.type === 'CallExpression') {
      const callee = node.callee as Node
      if (callee.type === 'Identifier' && REDIRECTS.has(callee.name as string)) redirects = true
    }
  })
  return redirects && !renders
}

function isLiteral(attr: Node): boolean {
  const value = attr.value as Node | null
  if (!value) return false
  if (value.type === 'StringLiteral') return true
  if (value.type !== 'JSXExpressionContainer') return false
  const expression = value.expression as Node
  return expression.type === 'StringLiteral' || expression.type === 'TemplateLiteral'
}

function rootOf(dir: string): string | undefined {
  return ROOTS.find((root) => dir === root || dir.startsWith(`${root}/`))
}

function ancestors(dir: string): string[] {
  const parts = dir.split('/')
  return parts.map((_, index) => parts.slice(0, parts.length - index).join('/'))
}

/** A Back `ChipLink leftIcon={ArrowLeft}` among a file's elements. */
function hasBackLink(elements: Node[]): boolean {
  return elements.some((element) => {
    if (jsxElementName(element) !== 'ChipLink') return false
    const icon = (attributeNamed(element, 'leftIcon')?.value as Node | null)?.expression as
      Node | undefined
    return icon?.type === 'Identifier' && icon.name === 'ArrowLeft'
  })
}

/** An `ErrorState` with a `backHref` among an error boundary's elements. */
function hasErrorBack(elements: Node[]): boolean {
  return elements.some(
    (element) => jsxElementName(element) === 'ErrorState' && attributeNamed(element, 'backHref')
  )
}

/**
 * Every boundary violation among `files`, a map of paths relative to `apps/sim/app` to their
 * source. Only `page.tsx`, `error.tsx` and `loading.tsx` are read, each parsed once.
 */
export function findRouteBoundaryViolations(files: ReadonlyMap<string, string>): RouteViolation[] {
  const violations: RouteViolation[] = []
  const programs = new Map<string, Node>()
  const programOf = (file: string) => {
    let program = programs.get(file)
    if (!program) {
      program = parseSource(file, files.get(file) as string)
      programs.set(file, program)
    }
    return program
  }
  const elementsOf = (file: string) =>
    collect(programOf(file), (node) => node.type === 'JSXElement')
  const dirsWith = (name: string) =>
    new Set(
      [...files.keys()]
        .filter((file) => path.posix.basename(file) === name)
        .map((file) => path.posix.dirname(file))
    )
  const errorDirs = dirsWith('error.tsx')
  const pageDirs = dirsWith('page.tsx')
  const hasPageBelow = (dir: string) =>
    [...pageDirs].some((pageDir) => pageDir.startsWith(`${dir}/`))

  for (const dir of [...pageDirs].sort()) {
    const root = rootOf(dir)
    if (!root || dir in OWN_BOUNDARY) continue
    if (isRedirectOnly(programOf(`${dir}/page.tsx`))) continue
    const covered = ancestors(dir).some(
      (candidate) => candidate !== root && candidate.startsWith(root) && errorDirs.has(candidate)
    )
    if (!covered) {
      violations.push({
        rule: 'missing-error',
        file: `${dir}/page.tsx`,
        detail: `no error.tsx between this page and ${root}, so a failure shows the root's "${ROOT_TITLE}"`,
      })
    }
  }

  for (const dir of [...errorDirs].sort()) {
    const root = rootOf(dir)
    if (!root || !(pageDirs.has(dir) || hasPageBelow(dir))) continue
    const file = `${dir}/error.tsx`
    const elements = elementsOf(file)
    const state = elements.find((element) => jsxElementName(element) === 'ErrorState')
    const titleAttribute = state ? attributeNamed(state, 'title') : undefined
    const title = titleAttribute ? jsxAttributeText(titleAttribute) : undefined
    const expected = dir === root ? ROOT_TITLE : undefined
    if (expected ? title !== expected : !title || !ERROR_TITLE.test(title)) {
      violations.push({
        rule: 'error-title',
        file,
        detail: `ErrorState title ${title === undefined ? 'is not a literal' : `is "${title}"`}; expected ${expected ? `"${expected}"` : '"Couldn\'t load <lowercase noun>"'}`,
      })
    }
    const segment = path.posix.basename(dir)
    if (dir === root || !/^\[[^.]/.test(segment) || NO_LIST.has(segment)) continue
    if (!hasErrorBack(elements)) {
      violations.push({
        rule: 'error-back',
        file,
        detail: 'a record route error needs `ErrorState backHref` to its list',
      })
    }
  }

  for (const file of [...files.keys()].sort()) {
    if (path.posix.basename(file) !== 'loading.tsx') continue
    const dir = path.posix.dirname(file)
    const program = programOf(file)
    const returnsNull = collect(
      program,
      (node) =>
        (node.type === 'ReturnStatement' &&
          (node.argument as Node | null)?.type === 'NullLiteral') ||
        (node.type === 'ArrowFunctionExpression' && (node.body as Node).type === 'NullLiteral')
    )
    if (returnsNull.length) {
      violations.push({
        rule: 'loading-null',
        file,
        detail: 'returns null, so a slow load paints a blank page',
      })
    }
    if (!rootOf(dir)) continue
    const elements = collect(program, (node) => node.type === 'JSXElement')
    for (const element of elements) {
      for (const name of ['searchPlaceholder', 'placeholder']) {
        const attr = attributeNamed(element, name)
        if (attr && isLiteral(attr)) {
          violations.push({
            rule: 'loading-placeholder',
            file,
            detail: `${name} is a literal; import the page's constant so the two cannot drift`,
          })
        }
      }
    }
    const paintsBack =
      hasBackLink(elements) || elements.some((element) => attributeNamed(element, 'backHref'))
    if (!paintsBack || dir in OWN_BOUNDARY) continue
    if (!errorDirs.has(dir) || !hasErrorBack(elementsOf(`${dir}/error.tsx`))) {
      violations.push({
        rule: 'loading-back',
        file,
        detail: errorDirs.has(dir)
          ? 'the loader paints a Back, but its error.tsx passes no `ErrorState backHref`'
          : 'the loader paints a Back, but the route has no error.tsx of its own, so a failure drops it',
      })
    }
  }

  return violations
}

function readRoutes(): Map<string, string> {
  const files = new Map<string, string>()
  const base = path.join(ROOT, APP_DIR)
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'api' || dir !== base) visit(full)
      } else if (/^(?:page|error|loading)\.tsx$/.test(entry.name)) {
        files.set(path.relative(base, full).split(path.sep).join('/'), readFileSync(full, 'utf8'))
      }
    }
  }
  visit(base)
  return files
}

function main(): void {
  const files = readRoutes()
  const violations = findRouteBoundaryViolations(files)
  if (violations.length === 0) {
    console.log(`✓ check-route-boundaries: ${files.size} route files, every boundary in shape`)
    process.exit(0)
  }
  console.error('✗ check-route-boundaries: route boundaries out of shape\n')
  for (const violation of violations) {
    console.error(`    ${APP_DIR}/${violation.file}  [${violation.rule}] ${violation.detail}`)
  }
  console.error(
    '\nSee the header of scripts/check-route-boundaries.ts for each rule and its fix. Fix the route; the allowlists are for routes that catch their own errors.'
  )
  process.exit(1)
}

if (import.meta.main) main()
