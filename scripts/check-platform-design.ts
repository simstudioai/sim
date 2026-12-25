#!/usr/bin/env bun
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import ts from '@typescript/typescript6'
import postcss from 'postcss'
import { emcnPackages, emcnTypeScriptPaths, resolveEmcnImport } from './emcn-packages'
import {
  type AllowlistName,
  allowlistReasonFindings,
  type PlatformAllowlists,
  staleAllowlistFindings,
} from './platform-allowlists'
import {
  DEPLOYED_CHAT_ROUTES,
  ORGANIZATION_ROUTES,
  PRODUCT_ROUTES,
} from './platform-product-routes'
import { ruleDocumentation } from './platform-rule-docs'
import {
  classifyPage,
  echoesNoResultsQuery,
  type HelperCopyKind,
  handRole,
  hasAsciiEllipsis,
  helperCopy,
  inFixtureBranch,
  isEmptyInSurface,
  isFixtureModeBranch,
  isHandBack,
  isHandConfirm,
  isHandSave,
  isInlineNotice,
  isLoadingCopy,
  isNativeTitle,
  isSwitchInRow,
  isUnownedLoadFailure,
  mismatchedIcon,
  titleCaseWords,
} from './platform-source-rules'
import { productUsage } from './platform-variant-usage'
/**
 * Enforces the design ownership boundary for the Platform: its product routes in the main app
 * (`PRODUCT_ROUTES`), with their private data seam, shared helpers, fixtures and styles (`_lib`,
 * `_fixtures`, `_styles`). Only a real screen, or a Base used by one, can establish a variant.
 * Native layout and interactive behavior are checked in the browser.
 */
import { registryMirror } from './registry-mirror'
import { listRepoFiles } from './repo-files'

const root = path.resolve(
  process.argv.slice(2).find((argument) => !argument.startsWith('--')) ??
    path.resolve(import.meta.dir, '..')
)
const app = path.join(root, 'apps/sim')
const packages = emcnPackages(root)
/**
 * The exceptions the audited tree grants (`scripts/platform-allowlists.ts`); a tree without that
 * module grants none. Each consulted entry is recorded, so `stale-allowlist` can name the rest.
 */
const allowlistModule = path.join(root, 'scripts/platform-allowlists.ts')
const allowlists: Partial<PlatformAllowlists> = existsSync(allowlistModule)
  ? (await import(allowlistModule)).PLATFORM_ALLOWLISTS
  : {}
const consulted = new Map<string, Set<string>>()
/** Whether `name` grants `entry`, recording the grant. Call it only where a finding would otherwise fire. */
function grants(name: AllowlistName, entry: string): boolean {
  if (!Object.hasOwn(allowlists[name] ?? {}, entry)) return false
  const entries = consulted.get(name) ?? new Set<string>()
  entries.add(entry)
  consulted.set(name, entries)
  return true
}
/** The product's data layer: its seam, shared helpers, fixtures and bootstrap styles. */
const DATA_LAYER = ['_lib/', '_fixtures/', '_styles/'].map((folder) => `${PRODUCT_ROUTES}${folder}`)
const inDataLayer = (file: string) => DATA_LAYER.some((folder) => file.startsWith(folder))
/** What the Platform's design rules govern: the product routes and their data layer. */
const inPlatformTree = (file: string) => file.startsWith(PRODUCT_ROUTES)
/** The one file viewer. The product draws it as a whole page, so its messages follow the page's rules. */
const FILE_VIEWER = 'components/file-viewer/'
const shared = '../../packages/emcn/src/'
const system = '../../packages/emcn-platform/src/'
const systems = [shared, system]
const packageSources = packages.map((owner) => `${path.relative(app, owner.source)}/`)
const isSystem = (file: string) => systems.some((owner) => file.startsWith(owner))
const isComponent = (file: string) =>
  systems.some((owner) => file.startsWith(`${owner}components/`))
const isFoundation = (file: string) => systems.some((owner) => file.startsWith(`${owner}styles/`))
const isCatalog = (file: string) => systems.some((owner) => file.startsWith(`${owner}catalog/`))
const catalog = `${system}catalog/`
const variantsPath = `${catalog}variants.json`
const evidencePath = `${catalog}evidence.json`
const productFiles = new Set([
  '01M6A91A32GBA6GTN4HASVG0ER',
  '01M6ABW6M1BXJE1J513A6VR6TY',
  '01M6F0RKAQMZQJGC8PD5PR0SSE',
])
const libraryFiles = {
  shared: { L: '01M6ASMJ22TS7WG8Q3P5YTHWWD', D: '01M6ASMN2120W3CEDT8FXWCTQX' },
  platform: { L: '01M6ASMDKJ81HACJGPNYCJQVVT', D: '01M6ASMG4R446K2Z96JZRXZFX7' },
} as const

type Location = [string, string, string]
interface Evidence {
  key: string
  family: string
  owner: string
  theme: 'L' | 'D'
  scope: keyof typeof libraryFiles
  base: Location
  use: Location
  parentKey?: string
}
type Variants = Record<string, Record<string, Record<string, string[]>>>
const read = (file: string) => readFileSync(path.join(app, file), 'utf8')
/**
 * The Workflows tab's canvas reproduces the legacy editor's canvas pixel for pixel, as the user
 * required ("the workflow blocks themselves and the canvas nodes and the loops ... must look the exact
 * same"). Its blocks, handles, borders, edges, subflow containers, notes and cursors are the legacy
 * renderer's views copied into this one folder, so it keeps the renderer's pixel geometry and type
 * metrics (shared with its JS layout math in `@sim/workflow-renderer/dimensions`), its literal palette
 * and timings, its decorative SVG, its local component sizes and focus treatment, and React Flow's
 * inline style for node geometry and block colors. Its colors otherwise come from the legacy canvas
 * tokens, declared once in `workflow-canvas/canvas-tokens.module.css`. Chrome around the canvas
 * (menus, panels, dialogs, the toolbar) lives outside this folder and keeps every rule.
 */
const WORKFLOW_CANVAS = `${PRODUCT_ROUTES}_components/workspace/workflows/canvas/`
const WORKFLOW_CANVAS_RULES: ReadonlySet<string> = new Set([
  'consumer-style',
  'focus-style',
  'icon-owner',
  'motion-timing',
  'prop-spread',
  'raw-color',
  'raw-geometry',
  'style-api',
  'untokenized-style',
  'variant-declaration',
])
/** Custom properties the canvas's own modules declare, readable only from those modules. */
const workflowCanvasTokens = new Set<string>([
  // The legacy document faces: next/font sets the first on the canvas root; the second falls back.
  '--font-season',
  '--font-martian-mono',
])

/** Each distinct finding, rendered; `location` may carry a `:line` suffix. */
const findings = new Map<string, { rule: string; file: string }>()
function report(rule: string, location: string, message: string) {
  if (location.startsWith(WORKFLOW_CANVAS) && WORKFLOW_CANVAS_RULES.has(rule)) return
  findings.set(`${location} [${rule}] ${message}`, {
    rule,
    file: location.replace(/:\d+$/, ''),
  })
}

for (const owner of packages) {
  for (const dependency of Object.keys({
    ...owner.manifest.dependencies,
    ...owner.manifest.peerDependencies,
  })) {
    if (dependency === '@sim/emcn-legacy')
      report(
        'legacy-import',
        path.relative(app, path.join(owner.directory, 'package.json')),
        dependency
      )
    if (
      packages.some(
        (target) =>
          target.name === dependency && target.name !== '@sim/emcn' && target.name !== owner.name
      )
    )
      report(
        'design-dependency',
        path.relative(app, path.join(owner.directory, 'package.json')),
        dependency
      )
  }
}

/** Source and CSS files the repo lists (`listRepoFiles`), relative to the app. */
const listedFiles = listRepoFiles(root)
  .filter((file) => /\.(?:[cm]?[jt]sx?|css)$/.test(file))
  .map((file) => path.relative(app, path.join(root, file)))
/** The listed files under `dir` (relative to the app), or every file inside the app. */
const files = (dir = '') =>
  listedFiles.filter((file) =>
    dir ? file.startsWith(`${dir.replace(/\/$/, '')}/`) : !file.startsWith('../')
  )

const variants: Variants = JSON.parse(read(variantsPath))
const evidence: Evidence[] = JSON.parse(read(evidencePath))
const keys = new Map(evidence.map((row) => [row.key, row]))
if (!keys.size) report('paper-base', evidencePath, 'Missing Platform evidence')
const validLocation = (value: Location) =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every((x) => typeof x === 'string' && x.length > 0) &&
  /^p-/.test(value[1])

for (const row of evidence) {
  if (
    !/^C\d{4}$/.test(row.key) ||
    !row.owner ||
    !row.family ||
    !validLocation(row.base) ||
    libraryFiles[row.scope]?.[row.theme] !== row.base[0] ||
    !validLocation(row.use) ||
    keys.get(row.key) !== row
  )
    report('paper-base', evidencePath, row.key)
}
function reachesScreen(row: Evidence | undefined, visited = new Set<string>()): boolean {
  if (!row || visited.has(row.key) || !validLocation(row.use)) return false
  if (productFiles.has(row.use[0])) return true
  const parent = row.parentKey && keys.get(row.parentKey)
  visited.add(row.key)
  return (
    !!parent &&
    parent.base[0] === row.use[0] &&
    parent.base[1] === row.use[1] &&
    reachesScreen(parent, visited)
  )
}
for (const row of evidence) {
  if (!reachesScreen(row))
    report('variant-use', evidencePath, `${row.key}: needs a Use rooted in a Platform screen`)
}
const recipesPath = `${catalog}recipes.json`
const recipes: Record<string, { slots: Record<string, string> }> = JSON.parse(read(recipesPath))
for (const [key, recipe] of Object.entries(recipes)) {
  if (keys.get(key)?.owner !== 'ComponentRecipe')
    report('recipe-owner', recipesPath, `${key} lacks a structural master`)
  for (const nested of Object.values(recipe.slots)) {
    if (!['text', 'media', 'trend', 'bars', 'donut'].includes(nested) && !keys.has(nested))
      report('recipe-owner', recipesPath, `${key} names unknown slot master ${nested}`)
  }
}
const exportedOwners = new Set<string>()
const declarations = new Set<string>()
for (const [owner, props] of Object.entries(variants)) {
  for (const [prop, values] of Object.entries(props)) {
    for (const [value, ids] of Object.entries(values)) {
      if (
        !Array.isArray(ids) ||
        ids.some((id) => keys.get(id)?.owner !== owner || !reachesScreen(keys.get(id)))
      ) {
        report(
          'variant-use',
          variantsPath,
          `${owner}.${prop}=${value}: missing reachable Paper key`
        )
      }
      const variant = `${owner}.${prop}=${value}`
      if (Array.isArray(ids) && !ids.length && !grants('CODE_FIRST_VARIANTS', variant)) {
        report(
          'variant-evidence',
          variantsPath,
          `${variant}: name its Paper key, or its reason in CODE_FIRST_VARIANTS`
        )
      }
    }
  }
}

/**
 * EMCN is frozen, so a code-first variant can only explain one EMCN already has: each
 * `CODE_FIRST_VARIANTS` entry must name a literal value of that component's prop in the frozen
 * surface (`scripts/emcn-surface.json`), never one added beside it. A component EMCN does not export
 * has no recorded surface, so its owner is listed in `UNEXPORTED_VARIANT_OWNERS` with the reason.
 */
const surfacePath = path.join(root, 'scripts/emcn-surface.json')
const frozenSurface: Record<string, { exports?: Record<string, unknown> }> = existsSync(surfacePath)
  ? JSON.parse(readFileSync(surfacePath, 'utf8'))
  : {}
const frozenVariant = (owner: string, prop: string, value: string) =>
  Object.values(frozenSurface).some((surface) =>
    Object.values(surface.exports ?? {}).some((subpath) => {
      const shape = (subpath as { props?: Record<string, Record<string, unknown>> }).props?.[
        owner
      ]?.[prop]
      const values = Array.isArray(shape) ? shape : (shape as { '…types'?: unknown })?.['…types']
      return Array.isArray(values) && values.includes(value)
    })
  )
for (const variant of Object.keys(allowlists.CODE_FIRST_VARIANTS ?? {})) {
  const [, owner = '', prop = '', value = ''] = /^(\w+)\.(\w+)=(.+)$/.exec(variant) ?? []
  if (!frozenVariant(owner, prop, value) && !grants('UNEXPORTED_VARIANT_OWNERS', owner))
    report(
      'variant-evidence',
      'scripts/platform-allowlists.ts',
      `CODE_FIRST_VARIANTS names ${variant}, which EMCN's frozen surface (scripts/emcn-surface.json) does not have; compose an existing variant instead of adding one`
    )
}

const dataSeam = 'app/(product)/_lib/data/'
/** Whether a file belongs to the product route tree, whose `_components` are private to their route. */
const inRouteTree = (file: string) => file.startsWith(PRODUCT_ROUTES) && !inDataLayer(file)
/**
 * The product's root layout is the bootstrap for its routes: it loads the host's analytics, consent,
 * desktop and public-environment pieces the site's root layout loads, so it alone may import them.
 */
const PRODUCT_ROOT_LAYOUT = `${PRODUCT_ROUTES}layout.tsx`
/** Deployed chats compose the parts every product page shares, from a root of their own. */
const inDeployedChat = (file: string) => file.startsWith(DEPLOYED_CHAT_ROUTES)
/** `DirectoryBack`, the page-level way back, whose chip carries the back glyph. */
const BACK_OWNER = `${PRODUCT_ROUTES}_components/resource-directory/resource-directory.tsx`
/** The shared settings parts, where `SettingsSaveBar`, `SwitchRow` and `SettingsList` compose their primitives. */
const SETTINGS_PARTS = `${PRODUCT_ROUTES}_components/settings-parts/`
/** The one table cell whose width is a caller's value, carried to its CSS as a custom property. */
const COLUMN_WIDTH_OWNER = `${shared}components/data-display/data-display`
/** The calendar day column, which places each event by its time through an inline style. */
const CALENDAR_DAY = `${ORGANIZATION_ROUTES}home/_components/calendar-day/calendar-day.tsx`
const seamRoots = ['hooks/queries', 'lib/api']
/** React, its hooks and stores: what makes a module stateful, so never a `_lib/shared` import. */
const sharedStatefulImports = [
  /^react(?:-dom)?$/,
  /^nuqs$/,
  /^next\/navigation$/,
  /^@tanstack\/react-query$/,
  /^@c15t\//,
  /^@\/(?:hooks|stores|ee\/[^/]+\/hooks)\//,
]
const isServerOnly = (file: string) => /^import 'server-only'$/m.test(read(file))
/** A seam module that runs only on the server, or a test, which no bundle includes. */
const runsOnServer = (file: string) => /\.test\.tsx?$/.test(file) || isServerOnly(file)
/** Each pulls in a whole subsystem, which only the workflow editor's seam may bundle. */
const seamClosureBanned = /^(?:blocks|tools|triggers)\/registry\.tsx?$/
const seamPackages =
  /^@sim\/(?:logger|browser-extension-protocol|browser-protocol|desktop-bridge|terminal-protocol|platform-authz\/predicates|realtime-protocol|auth\/principal|table-cells)(?:\/|$)/
/**
 * The Workflows tab runs the legacy editor's logic unchanged (the user asked for the canvas exactly
 * as it is), so its seam folders are the one place the blocks and tools registry, the workflow
 * packages and the editor's context providers may cross. A knowledge connector's selector fields
 * resolve their options through the same blocks registry, so their isolated folder shares the
 * exception. Everything else keeps the rules above.
 */
const workflowSeam =
  /^app\/\(product\)\/_lib\/data\/(?:workflows|workflow-editor|workflow-deploy|knowledge\/connector-selectors)\//
/**
 * The workflow model, the catalog's canonical sub-block index, the renderer's pure layout data and
 * the legacy glyph set block configs already name their icons from. The realtime protocol is already
 * in `seamPackages`, which covers these folders too.
 */
const workflowSeamPackages =
  /^@sim\/workflow-types(?:\/|$)|^@sim\/workflow-code\/catalog\/canonical-index$|^@sim\/workflow-renderer\/(?:dimensions|note-colors|note-content|tile-icon-color)$|^@sim\/emcn-legacy\/icons$/
const workflowClosureGlyphs = /^components\/icons\/[\w-]+\.tsx$/
function resolveImport(file: string, specifier: string) {
  const workspace = resolveEmcnImport(packages, specifier, path.join(app, file))
  if (workspace) return path.relative(app, workspace)
  if (specifier.startsWith('@/')) return path.normalize(specifier.slice(2))
  if (specifier.startsWith('.')) return path.normalize(path.join(path.dirname(file), specifier))
  return null
}
function privateRouteOwner(file: string) {
  if (!inRouteTree(file)) return
  const owner = /^((?:.*\/)?)_components(?:\/|$)/.exec(file.slice(PRODUCT_ROUTES.length))?.[1]
  return owner === undefined ? undefined : `${PRODUCT_ROUTES}${owner}`
}
const privateRoute = (file: string) => Boolean(privateRouteOwner(file))

function checkImport(file: string, specifier: string, dynamic = false, typesOnly = false) {
  const target = resolveImport(file, specifier)
  const inPlatform = inPlatformTree(file) || isSystem(file)
  const primitive = isComponent(file)
  const modernPackage =
    file.startsWith('../../packages/emcn') && !file.startsWith('../../packages/emcn-legacy/')
  if (/^@sim\/emcn(?:-auth|-docs|-platform)?$/.test(specifier))
    report('family-import', file, 'Import the public EMCN family subpath')
  if (modernPackage && /^@sim\/emcn-legacy(?:\/|$)/.test(specifier))
    report('legacy-import', file, specifier)
  const packageOwner = packages.find((owner) =>
    path.join(app, file).startsWith(owner.source + path.sep)
  )
  const targetOwnerPackage =
    target && packages.find((owner) => path.join(app, target).startsWith(owner.source + path.sep))
  if (
    packageOwner &&
    targetOwnerPackage &&
    targetOwnerPackage.name !== '@sim/emcn' &&
    targetOwnerPackage.name !== packageOwner.name
  )
    report(
      'design-dependency',
      file,
      'Surface packages compose Shared, never another surface package'
    )
  if (modernPackage && target && !target.startsWith('../../packages/'))
    report('design-dependency', file, 'EMCN packages cannot import application code')
  if (inPlatform && /^@base-ui\/react(?:\/|$)/.test(specifier) && !primitive)
    report('primitive-owner', file, 'Use the Platform component that owns this Base UI primitive')
  if (specifier === '@sim/emcn/button/control-row' && inRouteTree(file) && !keepsOwnStyling(file))
    report(
      'exempt-only',
      file,
      'ControlRow serves only the pages the brief leaves on their own styling; use Button'
    )
  if (
    !typesOnly &&
    (primitive || inRouteTree(file)) &&
    target?.replace(/\.tsx?$/, '') === `${system}catalog/component-recipe`
  )
    report(
      'specimen-owner',
      file,
      'Render an EMCN component; static Paper specimens belong in the workbench'
    )
  const targetOwner = target && privateRouteOwner(target)
  if (target?.endsWith('.module.css') && (targetOwner || isComponent(target))) {
    const sameFamily = path.dirname(file) === path.dirname(target)
    const sharedPrimitiveRecipe =
      primitive && isComponent(target) && target.endsWith('.shared.module.css')
    if (!sameFamily && !sharedPrimitiveRecipe)
      report('private-recipe', file, `Use the component that owns ${specifier}; its CSS is private`)
  }
  if (targetOwner) {
    const dataContract =
      typesOnly && (file.startsWith('app/(product)/_fixtures/') || file.startsWith(dataSeam))
    const sharedByDeployedChat = inDeployedChat(file) && targetOwner === PRODUCT_ROUTES
    if (!file.startsWith(targetOwner) && !dataContract && !sharedByDeployedChat)
      report('private-composition', file, `Promote ${specifier} before using it outside its route`)
  }
  const inSeam = file.startsWith(dataSeam) || file.startsWith('app/(product)/_lib/shared/')
  const seamTarget =
    inSeam &&
    target !== null &&
    (grants('seamHelpers', target) ||
      (runsOnServer(file) && grants('serverSeamHelpers', target)) ||
      seamRoots.some((root) => target === root || target.startsWith(`${root}/`)))
  // Shared helpers stay pure; a shared model may name the design system's icon or menu types.
  const sharedNamesDesignSystemType = typesOnly && Boolean(target && isSystem(target))
  if (
    file.startsWith('app/(product)/_lib/shared/') &&
    target &&
    /^app\/\(product\)\/(?!_lib\/shared\/)/.test(target) &&
    !sharedNamesDesignSystemType
  )
    report('shared-import', file, `app/(product)/_lib/shared may only import itself: ${specifier}`)
  if (
    file.startsWith('app/(product)/_lib/shared/') &&
    !typesOnly &&
    sharedStatefulImports.some((pattern) => pattern.test(specifier))
  )
    report(
      'shared-import',
      file,
      `app/(product)/_lib/shared holds pure helpers; hooks and stores live in _lib/data: ${specifier}`
    )
  if (
    (target &&
      ((inPlatformTree(target) && !inPlatform && !inDeployedChat(file)) ||
        (inPlatform &&
          !inPlatformTree(target) &&
          !isSystem(target) &&
          !grants('platformHostModules', target))) &&
      !seamTarget &&
      file !== PRODUCT_ROOT_LAYOUT) ||
    (inPlatform &&
      file !== PRODUCT_ROOT_LAYOUT &&
      /^@sim\/(?!utils(?:\/|$)|emcn(?:-platform)?(?:\/|$))/.test(specifier) &&
      !(inSeam && seamPackages.test(specifier)) &&
      !(workflowSeam.test(file) && workflowSeamPackages.test(specifier)) &&
      // Tests take the repo's shared mocks, which never ship.
      !(/\.test\.tsx?$/.test(file) && /^@sim\/testing(?:\/|$)/.test(specifier)) &&
      !(
        file === `${PRODUCT_ROUTES}_components/desktop-host/desktop-host.tsx` &&
        specifier === '@sim/desktop-bridge'
      ))
  ) {
    report('legacy-import', file, specifier)
  }
  if (
    target &&
    /^app\/\(product\)\/_fixtures\/(?!index(?:\.|$)|types(?:\.|$))/.test(target) &&
    !(file === 'app/(product)/_fixtures/index.ts' && dynamic) &&
    !(
      file.startsWith('app/(product)/_fixtures/settings/') &&
      target.startsWith('app/(product)/_fixtures/')
    ) &&
    !(file.startsWith('app/(product)/_fixtures/') && target === 'app/(product)/_fixtures/clock') &&
    !(
      /^app\/\(product\)\/_fixtures\/[\w-]+-data\.ts$/.test(file) &&
      target.startsWith('app/(product)/_fixtures/media/') &&
      /\.(?:png|jpe?g|webp)$/.test(target)
    )
  ) {
    report(
      'fixture-boundary',
      file,
      'Only the flagged server loader may dynamically import fixture data'
    )
  }
  if (isSystem(file) && target && inPlatformTree(target) && !isSystem(target)) {
    report('design-dependency', file, specifier)
  }
}

const tokens = new Set<string>()
const themeTokens = new Set<string>()
const layoutUtilities = new Set([
  'block',
  'inline-block',
  'inline',
  'contents',
  'hidden',
  'flex',
  'inline-flex',
  'grid',
  'flex-none',
  'flex-1',
  'flex-col',
  'flex-row',
  'flex-wrap',
  'shrink-0',
  'min-w-0',
  'min-h-0',
  'items-start',
  'items-end',
  'items-center',
  'items-stretch',
  'justify-start',
  'justify-center',
  'justify-end',
  'justify-between',
  'relative',
  'absolute',
  'overflow-hidden',
  'overflow-auto',
])
function themeUtility(utility: string) {
  if (layoutUtilities.has(utility)) return true
  const match =
    /^(gap(?:-[xy])?|p[xytrbl]?|m[xytrbl]?|rounded|bg|border|text)-([a-z][a-z0-9-]*)$/.exec(utility)
  if (!match) return false
  const [, kind, role] = match
  const namespace =
    kind === 'rounded' ? 'radius' : ['bg', 'border', 'text'].includes(kind) ? 'color' : 'spacing'
  return themeTokens.has(`--${namespace}-${role}`)
}
const positionerMeasurements = new Set([
  '--anchor-width',
  '--available-width',
  '--available-height',
])
/** The token registry: the only names a page or an EMCN component reads (`unknown-token`). */
const REGISTRY = `${shared}styles/system.css`
const registryTokens = new Set<string>()
/** Each foundation token's declared value; the registry's wins where a generated file repeats a name. */
const tokenValues = new Map<string, string>()
/** Every type master a page or an EMCN component names, by `data-type` code (`type-scale`). */
const typeUses: { location: string; code: string }[] = []
/** The registry's breakpoints in pixels; a query must write one of them (`breakpoint-token`). */
const breakpointWidths = new Set<number>()
/** A length's pixel value at the root font size, or NaN for anything else. */
function cssPixels(length: string) {
  const match = length.trim().match(/^((?:\d*\.)?\d+)(rem|em|px)$/)
  if (!match) return Number.NaN
  return Number(match[1]) * (match[2] === 'px' ? 1 : 16)
}
/**
 * Where a value mints a measure of its own instead of naming a registry token (`token-arithmetic`).
 * A token may be negated, offset by its negative half to center on an edge, doubled for both sides
 * inside a sum (`100% - 2 * padding`), or halved inside a difference to center one thing in another; a
 * count of lines and a share of a container or the whole
 * viewport are proportions. Anything else multiplies or divides a token into a new size, or takes a
 * fraction of the viewport as one: name it in the registry instead.
 */
function arithmeticProblems(value: string): string[] {
  const problems = new Set<string>()
  const mint = () => problems.add(`Name this measure in the registry: ${value.trim()}`)
  let expression = value
    .replace(/var\(\s*--leading-[\w-]+\s*\)/g, ' LINE ')
    .replace(/var\(\s*--[\w-]+\s*\)/g, ' TOKEN ')
    .replace(/(?<![\w.])100(?:d|s|l)?v(?:h|w|i|b)\b/g, ' SHARE ')
  for (const [share] of expression.matchAll(
    /(?<![\w.])(?:\d*\.)?\d+(?:d|s|l)?v(?:h|w|i|b|min|max)\b/g
  ))
    problems.add(`A share of the viewport is not a size; name it in the registry: ${share}`)
  expression = expression
    .replace(/(?<![\w.])(?:\d*\.)?\d+(?:%|cq(?:i|w|h|b|min|max))/g, ' SHARE ')
    .replace(/(?<![\w.])(?:\d*\.)?\d+(?:px|pt|rem|em|ch|lh|cap|ex|ic|fr|deg|ms|s)\b/g, ' LENGTH ')
  const operand = '(TOKEN|SUM|LINE|SHARE|LENGTH|NUMBER)'
  const factor = '(-?(?:\\d*\\.)?\\d+)'
  for (let pass = 0; pass < 20; pass += 1) {
    const group = expression.match(/([a-z-]*)\(([^()]*)\)/i)
    const inner = group ? group[2] : expression
    const additive = /\s[+-]\s/.test(inner)
    // A negative half offsets a thing by half its own measure, to center it on an edge.
    const allowed = (amount: string, kind: string) =>
      (kind !== 'TOKEN' && kind !== 'SUM') ||
      amount === '-1' ||
      amount === '-0.5' ||
      (amount === '2' && additive)
    for (const [, amount, kind] of inner.matchAll(
      new RegExp(`${factor}\\s*\\*\\s*${operand}`, 'g')
    ))
      if (!allowed(amount, kind)) mint()
    for (const [, kind, amount] of inner.matchAll(
      new RegExp(`${operand}\\s*\\*\\s*${factor}`, 'g')
    ))
      if (!allowed(amount, kind)) mint()
    for (const [, kind, divisor] of inner.matchAll(
      new RegExp(`${operand}\\s*\\/\\s*${factor}`, 'g')
    ))
      if (
        (kind === 'TOKEN' || kind === 'SUM') &&
        !(divisor === '-2' || (divisor === '2' && (additive || kind === 'SUM')))
      )
        mint()
    if (!group) break
    const kind = /SHARE/.test(inner)
      ? 'SHARE'
      : /TOKEN|SUM/.test(inner)
        ? additive
          ? 'SUM'
          : 'TOKEN'
        : /LINE/.test(inner)
          ? 'LINE'
          : /LENGTH/.test(inner)
            ? 'LENGTH'
            : 'NUMBER'
    expression = expression.replace(group[0], ` ${kind} `)
  }
  return [...problems]
}
/** Whether a stylesheet is one the brief lets define its own geometry (L327, L335). */
function definesOwnGeometry(file: string) {
  return grants('OWN_GEOMETRY_OWNERS', file)
}
/** What the shell publishes as its state changes, for content that clears its floating controls. */
const shellState = new Set(['--ui-navigation-inset', '--shell-tray-lift'])
/** Whether a stylesheet belongs to a page the brief leaves on its own styling (L656, L672). */
function keepsOwnStyling(file: string) {
  const owner = Object.keys(allowlists.REGISTRY_EXEMPT_PAGES ?? {}).find((prefix) =>
    file.startsWith(prefix)
  )
  return owner !== undefined && grants('REGISTRY_EXEMPT_PAGES', owner)
}
const sheets = new Map<string, postcss.Root>()
/**
 * A rule's own `margin-inline: calc(-1 * var(--ui-row-inset))`, which reaches a surface past the
 * text edge as `PageOverflow` does. A box that pads the inset back (a scroller or a single control
 * keeping its content on the edge) and a bleed only at one size (`@media`, `@container`) differ.
 */
function isHandBleed(declaration: postcss.Declaration): boolean {
  const rule = declaration.parent
  return (
    declaration.prop === 'margin-inline' &&
    /^calc\(\s*-1\s*\*\s*var\(\s*--(?:ui-row-inset|padding-control)\s*(?:,[^)]*)?\)\s*\)$/.test(
      declaration.value
    ) &&
    rule?.type === 'rule' &&
    rule.parent?.type === 'root' &&
    !(rule as postcss.Rule).nodes.some(
      (node) =>
        node.type === 'decl' &&
        node.prop === 'padding-inline' &&
        /^var\(\s*--(?:ui-row-inset|padding-control)\b/.test(node.value)
    )
  )
}
const classOwners = new Map<string, Set<string>>()
const variantProps = new Set(Object.values(variants).flatMap((props) => Object.keys(props)))
function checkCss(file: string, sheet: postcss.Root) {
  const base = isFoundation(file) || file === 'app/(product)/_styles/bootstrap.css'
  // Foundations define the tokens, so they read the whole token layer; so does a page the brief
  // leaves on its own styling. Everything else reads the registry and what it defines itself.
  const broadTokens = base || isCatalog(file) || keepsOwnStyling(file)
  const ownTokens = new Set<string>()
  sheet.walkDecls(/^--/, (decl) => {
    ownTokens.add(decl.prop)
  })
  if (!base && (!(isSystem(file) || privateRoute(file)) || !file.endsWith('.module.css'))) {
    report('css-owner', file, 'Move the recipe into its design owner')
  }
  sheet.walkAtRules((rule) => {
    if (rule.name === 'import' || rule.name === 'reference') {
      const specifier = rule.params.match(/(?:url\()?['"]([^'"]+)['"]/)?.[1]
      if (specifier)
        checkImport(
          file,
          specifier.startsWith('@') || !specifier.endsWith('.css') ? specifier : `./${specifier}`
        )
    }
    if (rule.name === 'apply') {
      if (
        (!isSystem(file) && !privateRoute(file)) ||
        rule.params.split(/\s+/).some((utility) => !themeUtility(utility))
      )
        report(
          'utility-token',
          file,
          `Use a structural utility or a named theme role: ${rule.params}`
        )
    }
    if (!base && ['import', 'theme', 'tailwind'].includes(rule.name)) {
      report('css-owner', file, `@${rule.name} outside foundations`)
    }
  })
  sheet.walkRules((rule) => {
    if (
      !/(?::focus(?:-visible|-within)?\b|\[data-focus(?:ed|-visible)?(?:\]|[=\s]))/i.test(
        rule.selector
      )
    )
      return
    if (
      file === `${system}styles/platform.css` &&
      rule.selector === '[data-platform-ui] :focus' &&
      rule.nodes.every(
        (node) => node.type === 'decl' && node.prop === 'outline' && node.value === 'none'
      )
    )
      return
    // Keyboard focus is visible, as review on the running app settled. Pointer focus stays unpainted.
    if (/:focus-visible/.test(rule.selector) && !/:focus(?!-visible)/.test(rule.selector)) return
    if (
      file === `${shared}components/search-field/search-field.module.css` &&
      rule.selector === '.search:is(:hover, :focus-within) .queryFrame::after' &&
      rule.nodes.every(
        (node) =>
          node.type === 'decl' &&
          node.prop === 'border-block-end-color' &&
          node.value === 'var(--color-subtle)'
      )
    )
      return
    if (
      file === `${shared}styles/global.css` &&
      rule.selector === '[data-platform-ui] :focus' &&
      rule.nodes.every(
        (node) => node.type === 'decl' && node.prop === 'outline' && node.value === 'none'
      )
    )
      return
    report(
      'focus-style',
      file,
      `DOM focus preserves the recipe's resting appearance: ${rule.selector}`
    )
  })
  if (!base) {
    sheet.walkRules((rule) => {
      for (const selector of rule.selectors) {
        const owners = [...selector.matchAll(/\.([\w-]+)/g)].flatMap(([, name]) => [
          ...(classOwners.get(`${file}.${name}`) ?? []),
        ])
        for (const [, prop, value] of selector.matchAll(
          /\[data-([\w-]+)\s*=\s*['"]?([\w-]+)['"]?\]/g
        )) {
          if (
            variantProps.has(prop) &&
            !(owners.length ? owners : Object.keys(variants)).some(
              (owner) => variants[owner]?.[prop]?.[value]
            )
          ) {
            report('variant-selector', file, `${selector} has no declared variant`)
          }
        }
      }
    })
  }
  sheet.walkDecls((declaration) => {
    const { prop, value, source, parent } = declaration
    if (
      privateRoute(file) &&
      /^(?:stroke(?:-width)?|fill)$/.test(prop) &&
      parent?.type === 'rule' &&
      parent.selectors.some((selector) => /\bsvg\s|\[data-interface-icon\]/.test(selector))
    ) {
      report(
        'icon-owner',
        `${file}:${source?.start?.line ?? 1}`,
        'Use the shared glyph ink and stroke; put chart paint on its own marks'
      )
    }
    if (prop === 'composes') {
      const from = value.match(/\bfrom\s+['"]([^'"]+)['"]/u)?.[1]
      if (from) checkImport(file, from)
    }
    const location = `${file}:${source?.start?.line ?? 1}`
    for (const [, token] of value.matchAll(/var\(\s*(--[\w-]+)/g)) {
      const positioned = isComponent(file) && positionerMeasurements.has(token)
      const columnWidth = token === '--column-width' && file.startsWith(COLUMN_WIDTH_OWNER)
      const canvasToken = file.startsWith(WORKFLOW_CANVAS) && workflowCanvasTokens.has(token)
      const known = broadTokens ? tokens.has(token) : registryTokens.has(token)
      if (
        !known &&
        !shellState.has(token) &&
        !ownTokens.has(token) &&
        !positioned &&
        !columnWidth &&
        !canvasToken
      )
        report('unknown-token', location, token)
    }
    if (base) return
    if (privateRoute(file) && isHandBleed(declaration) && !grants('ROW_BLEED_OWNERS', file))
      report(
        'page-overflow',
        location,
        'Wrap the surface in PageOverflow (@sim/emcn-platform/page-column) instead of a negative row inset'
      )
    if (
      /^(?:transition|animation)(?:-|$)/.test(prop) &&
      /(?:^|[^\w-])(?:\d*\.)?\d+(?:ms|s)\b/.test(value)
    )
      report('motion-timing', location, 'Use the shared motion duration instead of a local time')
    if (
      (prop === 'opacity' && /^(?:0)?\.\d+$/.test(value)) ||
      (/^(?:font(?:-family|-weight|-size)?|line-height|letter-spacing)$/.test(prop) &&
        !value.includes('var(') &&
        !/^(?:inherit|normal|initial|unset|0)$/.test(value))
    ) {
      report('untokenized-style', location, `Use a foundation recipe: ${prop}: ${value}`)
    }
    if (
      prop.startsWith('--') &&
      !file.startsWith(WORKFLOW_CANVAS) &&
      !grants('LOCAL_TOKEN_OWNERS', file)
    )
      report('css-owner', location, 'Token definitions belong in foundations')
    const literal = value.replace(/url\([^)]*\)|--[\w-]+|"[^"]*"|'[^']*'/gi, '')
    if (
      /(?:^|[^\w-])#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|(?:ok)?lch|(?:ok)?lab|color|device-cmyk)\(/i.test(
        literal
      ) ||
      [...literal.matchAll(/\b[a-z]+\b/gi)].some(
        ([word]) => !/^(transparent|currentcolor)$/i.test(word) && Bun.color(word, 'hex') !== null
      )
    ) {
      report('raw-color', location, `Use a color token: ${value}`)
    }
    if (
      [...literal.matchAll(/(-?(?:\d*\.)?\d+)(?:px|pt|rem|em|ch)\b/gi)].some(
        ([, length]) => Number(length) !== 0
      )
    )
      if (!grants('FRAMES_OUTSIDE_SURFACE', file))
        report('raw-geometry', location, `Use a foundation token: ${value}`)
    if (broadTokens) return
    if (!definesOwnGeometry(file))
      for (const problem of arithmeticProblems(value)) report('token-arithmetic', location, problem)
    if (prop === 'z-index' && !/^(?:auto|0|var\(--layer-[\w-]+\))$/.test(value.trim()))
      report('layer-token', location, `Stack on a registry layer: z-index: ${value}`)
    if (
      prop === 'opacity' &&
      parent?.type === 'rule' &&
      parent.selectors.some(
        (selector) =>
          /:disabled\b|\[(?:data|aria)-disabled\b/.test(selector) &&
          !/\[data-variant="primary"\]|\[data-variant="destructive"\]\[data-solid\]/.test(selector)
      )
    )
      report(
        'disabled-opacity',
        location,
        'A disabled control changes only its cursor; only a primary send or submit, or a solid red confirm, dims'
      )
  })
  if (broadTokens) return
  sheet.walkAtRules(/^(?:media|container)$/, (rule) => {
    for (const [length] of rule.params.matchAll(/(?:\d*\.)?\d+(?:rem|em|px)\b/g))
      if (!breakpointWidths.has(cssPixels(length)))
        report(
          'breakpoint-token',
          `${file}:${rule.source?.start?.line ?? 1}`,
          `Change layout at a registry breakpoint: ${rule.params}`
        )
  })
}

const sourceFiles = [
  ...files(),
  ...packages.flatMap((owner) =>
    existsSync(owner.source) ? files(path.relative(app, owner.source)) : []
  ),
]
const program = ts.createProgram(
  sourceFiles
    .filter(
      (file) =>
        (inPlatformTree(file) || isSystem(file)) &&
        /\.tsx?$/.test(file) &&
        !file.startsWith('scripts/platform-e2e/')
    )
    .map((file) => path.join(app, file)),
  {
    strictNullChecks: true,
    types: [],
    target: ts.ScriptTarget.ESNext,
    jsx: ts.JsxEmit.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: {
      [`@/${PRODUCT_ROUTES}*`]: [path.join(app, `${PRODUCT_ROUTES}*`)],
      ...emcnTypeScriptPaths(packages),
    },
  }
)
const checker = program.getTypeChecker()

type ElementTag = ts.JsxOpeningElement | ts.JsxSelfClosingElement

function jsxAttribute(node: ElementTag, name: string) {
  return node.attributes.properties.find(
    (attr): attr is ts.JsxAttribute => ts.isJsxAttribute(attr) && attr.name.getText() === name
  )
}

function jsxValue(node: ts.Node | undefined): string | undefined {
  if (!node) return
  if (ts.isJsxText(node) || ts.isStringLiteralLike(node)) return node.text.trim()
  if (ts.isJsxExpression(node) && node.expression) {
    const type = checker.getTypeAtLocation(node.expression)
    return type.isStringLiteral() ? type.value.trim() : `{${node.expression.getText()}}`
  }
}

function componentName(node: ElementTag) {
  const tag = node.tagName.getText()
  if (/^[a-z][\w-]*$/.test(tag)) return tag
  let symbol = checker.getSymbolAtLocation(node.tagName)
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
  const file = symbol?.valueDeclaration?.getSourceFile().fileName
  if (file && isComponent(path.relative(app, file))) return symbol?.name
}

function checkDialog(node: ElementTag, location: (node: ts.Node) => string) {
  const name = componentName(node)
  const reject = (part: ts.Node) =>
    report('dialog-owner', location(part), 'Use Dialog for form titles, actions and cancellation')
  if (name === 'DialogHeader' || name === 'DialogFooter') return reject(node)
  const role = jsxValue(jsxAttribute(node, 'role')?.initializer)
  const formModal = name === 'Dialog'
  if (
    !formModal &&
    name !== 'dialog' &&
    name !== 'DialogPopup' &&
    role !== 'dialog' &&
    role !== 'alertdialog'
  )
    return
  const title = jsxValue(jsxAttribute(node, 'title')?.initializer)
  if (name === 'DialogPopup') {
    const presentation = jsxAttribute(node, 'presentation')
    const command = jsxValue(presentation?.initializer) === 'command'
    if ((presentation && !command) || jsxAttribute(node, 'onSubmit')) reject(node)
    if (!(command ? jsxValue(jsxAttribute(node, 'label')?.initializer) : title))
      report(
        'dialog-name',
        location(node),
        'Give the dialog a title or the command palette an accessible label'
      )
    if (command) return
  }
  function inspect(child: ts.Node) {
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
      const tag = ts.isJsxElement(child) ? child.openingElement : child
      const part = componentName(tag)
      const label =
        ts.isJsxElement(child) && child.children.length === 1
          ? jsxValue(child.children[0])
          : undefined
      if (
        part === 'form' ||
        ((part === 'Button' || part === 'button') &&
          ((formModal && label === 'Cancel') ||
            jsxValue(jsxAttribute(tag, 'type')?.initializer) === 'submit')) ||
        (formModal && title && label === title && /^h[1-6]$/.test(part ?? ''))
      )
        reject(tag)
    }
    ts.forEachChild(child, inspect)
  }
  if (ts.isJsxOpeningElement(node)) node.parent.children.forEach(inspect)
  const steps = jsxAttribute(node, 'steps')?.initializer
  if (formModal && steps) inspect(steps)
}

const svgOwners = new Map<string, readonly string[]>([
  [`${shared}components/icon/icon.tsx`, ['Icon']],
  [`${shared}components/brand/wordmark.tsx`, ['Wordmark']],
  [`${shared}components/brand/provider-icon.tsx`, ['GoogleIcon', 'MicrosoftIcon', 'GithubIcon']],
])

function checkProps(name: string, node: ts.Node, file: string, owner: boolean) {
  const choices = new Map<string, Set<string | null>>()
  const type = checker.getTypeAtLocation(node)
  for (const shape of type.isUnion() ? type.types : [type]) {
    for (const member of shape.getProperties()) {
      const prop = member.getName()
      if (
        ['style', 'className', 'css', 'sx'].includes(prop) &&
        !(
          prop === 'className' &&
          (svgOwners.get(file)?.includes(name) ||
            (file === `${shared}components/brand/provider-icon.tsx` && name === 'ProviderIcon'))
        )
      )
        report('style-api', file, prop)
      if (
        !variants[name]?.[prop] &&
        !(owner && ['variant', 'size', 'tone', 'appearance', 'density'].includes(prop))
      )
        continue
      const values = choices.get(prop) ?? new Set<string | null>()
      const value = checker.getTypeOfSymbolAtLocation(member, node)
      for (const option of value.isUnion() ? value.types : [value]) {
        if (!(option.flags & ts.TypeFlags.Undefined))
          values.add(option.isStringLiteral() ? option.value : null)
      }
      choices.set(prop, values)
    }
  }
  for (const [prop, values] of choices) {
    declarations.add(`${name}.${prop}`)
    const expected = Object.keys(variants[name]?.[prop] ?? {})
    if (
      !expected.length ||
      expected.length !== values.size ||
      !expected.every((value) => values.has(value))
    ) {
      report('variant-declaration', file, `${name}.${prop}: declare only cataloged variant values`)
    }
  }
}

function isTypesOnly(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) return node.isTypeOnly
  const bindings = node.importClause?.namedBindings
  return Boolean(
    node.importClause?.isTypeOnly ||
      (bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length &&
        bindings.elements.every((binding) => binding.isTypeOnly) &&
        !node.importClause?.name)
  )
}

function runtimeImports(file: string): string[] {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest)
  const found: string[] = []
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!isTypesOnly(node)) found.push(node.moduleSpecifier.text)
    } else if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      found.push(node.moduleSpecifier.text)
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      found.push(node.arguments[0].text)
    } else if (
      // Webpack bundles an inline `require` as it would an import.
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      found.push(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

function resolveSource(file: string, specifier: string): string | null {
  const target = resolveImport(file, specifier)
  if (!target) return null
  for (const suffix of ['', '.ts', '.tsx', '.cjs', '/index.ts', '/index.tsx']) {
    if (statSync(path.join(app, target + suffix), { throwIfNoEntry: false })?.isFile())
      return target + suffix
  }
  return null
}

/**
 * Walks what the seam actually bundles, past the modules it names directly. A `.tsx` under `@/app`
 * or `@/components` is legacy UI riding in behind a hook, and so is any import of the legacy EMCN
 * barrel. The workflow seam is walked under its own exception; every other seam must reach neither
 * the block, tool or trigger registry nor legacy views, by a static or a dynamic import: outside
 * the workflow seam the canvas stores are reached only through `stores/workflows/canvas`, which
 * the editor connects. The walk starts from every seam module,
 * `app/(product)/_lib/shared`, and each `platformHostModules` entry, which views import directly. A server-only module is not walked from:
 * it never reaches a browser bundle.
 */
function checkSeamClosure() {
  const hostModules = Object.keys(allowlists.platformHostModules ?? {}).flatMap(
    (entry) => resolveSource('', `@/${entry}`) ?? []
  )
  /** A host module's own family folder (`components/file-viewer/`) is part of that host. */
  const hostFamilies = hostModules.flatMap(
    (file) => /^(?:components|app)\/[^/]+\//.exec(file)?.[0] ?? []
  )
  const roots = [...files(dataSeam), ...files('app/(product)/_lib/shared/'), ...hostModules].filter(
    (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !isServerOnly(file)
  )
  walkSeam(
    roots.filter((file) => workflowSeam.test(file)),
    true
  )
  walkSeam(
    roots.filter((file) => !workflowSeam.test(file)),
    false
  )

  function walkSeam(seeds: string[], workflow: boolean) {
    const visited = new Set<string>(seeds)
    const queue = [...seeds]
    for (let file = queue.pop(); file; file = queue.pop()) {
      for (const specifier of runtimeImports(file)) {
        // Logic modules name glyphs from the legacy icon set (block configs, table column types,
        // enrichments). Icons are not chrome, and product views never import them directly.
        if (specifier === '@sim/emcn-legacy/icons') continue
        if (/^@sim\/emcn-legacy(?:\/|$)/.test(specifier)) {
          report('seam-closure', file, `The data seam bundles legacy EMCN: ${specifier}`)
          continue
        }
        const target = resolveSource(file, specifier)
        if (!target || visited.has(target)) continue
        visited.add(target)
        queue.push(target)
        const view =
          !inDataLayer(target) && /^(?:app|components|ee\/[^/]+\/components)\/.*\.tsx$/.test(target)
        const allowedView =
          view &&
          (hostFamilies.some((family) => target.startsWith(family)) ||
            grants('seamClosureViews', target) ||
            (workflow &&
              (workflowClosureGlyphs.test(target) || grants('workflowClosureViews', target))))
        if ((seamClosureBanned.test(target) && !workflow) || (view && !allowedView))
          report(
            'seam-closure',
            target,
            `The data seam bundles this legacy module through ${file}; cut that edge`
          )
      }
    }
    return visited
  }
}

/** Runtime imports a normal build evaluates: every one outside a fixture build's branch. */
function liveImports(file: string): string[] {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node) => {
    const specifier =
      (ts.isImportDeclaration(node) && !isTypesOnly(node)) ||
      (ts.isExportDeclaration(node) && !node.isTypeOnly)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? node.arguments[0]
          : undefined
    if (specifier && ts.isStringLiteralLike(specifier) && !inFixtureBranch(node))
      found.push(specifier.text)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/**
 * Walks what a normal build evaluates from each product page and layout, skipping the branches a
 * fixture build takes, and fails any edge into fixture code: example data must never ship live.
 */
function checkFixtureReach() {
  const queue = files(PRODUCT_ROUTES).filter(isRouteEntry)
  const visited = new Set(queue)
  for (let file = queue.pop(); file; file = queue.pop()) {
    for (const specifier of liveImports(file)) {
      const target = resolveSource(file, specifier)
      if (!target) continue
      if (isFixturePath(target)) {
        report(
          'fixture-import-from-live',
          file,
          `A normal build evaluates this import of fixture code: ${specifier}; load it inside the fixture build's branch`
        )
        continue
      }
      if (visited.has(target) || !(inPlatformTree(target) || isSystem(target))) continue
      visited.add(target)
      queue.push(target)
    }
  }
}

/** The settings registries, which mount each server section the way a page mounts its view. */
const SECTION_REGISTRIES = [
  `${ORGANIZATION_ROUTES}settings/_components/section-registry.ts`,
  `${ORGANIZATION_ROUTES}settings/_components/settings-section/settings-section.tsx`,
  `${PRODUCT_ROUTES}_components/workspace/settings/section-registry.ts`,
  `${PRODUCT_ROUTES}_components/workspace/settings/workspace-settings-section/workspace-settings-section.tsx`,
]
const isFixturePath = (file: string) =>
  file === 'app/(product)/_fixtures' ||
  file.startsWith('app/(product)/_fixtures/') ||
  file.includes('/fixtures/')
const isRouteEntry = (file: string) => inRouteTree(file) && /\/(?:page|layout)\.tsx$/.test(file)
/** Where a fixture-mode value may decide what renders: entries, registries, their sections, fixtures. */
let fixtureBranchOwners: ReadonlySet<string> | undefined
function ownsFixtureBranch(file: string) {
  fixtureBranchOwners ??= new Set(
    SECTION_REGISTRIES.filter((registry) => existsSync(path.join(app, registry))).flatMap(
      (registry) => [
        registry,
        ...runtimeImports(registry).flatMap(
          (specifier) => resolveSource(registry, specifier) ?? []
        ),
      ]
    )
  )
  return (
    isRouteEntry(file) ||
    isFixturePath(file) ||
    file === 'app/(product)/_lib/data/mode.ts' ||
    fixtureBranchOwners.has(file)
  )
}

function checkJs(file: string, content: string) {
  const inPlatform = inPlatformTree(file) || isSystem(file)
  const inFileViewer = file.startsWith(FILE_VIEWER)
  if (
    !inPlatform &&
    !inFileViewer &&
    !content.includes('platform') &&
    !/\(product\)\/_(?:lib|fixtures|styles)\//.test(content) &&
    !content.includes('@sim/emcn') &&
    !file.startsWith('../../packages/')
  )
    return
  const programSource = program.getSourceFile(path.join(app, file))
  const sf =
    programSource ??
    ts.createSourceFile(
      file,
      content,
      ts.ScriptTarget.Latest,
      true,
      /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    )
  const owner = isSystem(file) || privateRoute(file)
  const ownsTimeLabels =
    file === 'app/(product)/_lib/shared/time.ts' ||
    file.startsWith('scripts/platform-e2e/') ||
    /\.test\.[jt]sx?$/.test(file)
  const authoredCopy = !file.startsWith('scripts/platform-e2e/') && !/\.test\.[jt]sx?$/.test(file)
  /** Product views and helpers, where the copy and ownership rules apply; EMCN is frozen. */
  const ownsProductCopy = inPlatformTree(file) && authoredCopy
  /** Fixture and generated data carries example names and titles, not interface copy. */
  const authoredData = !/(?:^|\/)_?fixtures\//.test(file) && !/\.generated\.[jt]sx?$/.test(file)
  const reported = new Set<string>()
  /** Reports `rule` once per file unless `allowlist` grants the file. */
  const reportFileOnce = (
    rule: string,
    allowlist: AllowlistName | null,
    node: ts.Node,
    message: string
  ) => {
    if (reported.has(rule) || (allowlist && grants(allowlist, file))) return
    reported.add(rule)
    report(rule, location(node), message)
  }
  if (inRouteTree(file) && path.basename(file) === 'page.tsx') {
    const kind = classifyPage(sf)
    if (kind === 'unclassified')
      report(
        'live-only-route',
        file,
        'Classify this page: branch on the fixture build, gate it live-only, or only redirect'
      )
    else if (kind === 'live-only' && !grants('LIVE_ONLY_ROUTES', file))
      report(
        'live-only-route',
        file,
        'A live-only page answers not found on a fixture build; give it a fixture branch, or list it in LIVE_ONLY_ROUTES with the reason'
      )
  }
  const modules = new Map<string, string>()
  const primitives = new Set<string>()
  const location = (node: ts.Node) =>
    `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`
  function ownsSvg(node: ElementTag) {
    const fn = ts.findAncestor(node, ts.isFunctionDeclaration)
    return (
      node.tagName.getText(sf) === 'svg' && fn?.name && svgOwners.get(file)?.includes(fn.name.text)
    )
  }
  function visit(node: ts.Node) {
    if (inPlatform && !ownsTimeLabels) {
      const factory =
        ts.isNewExpression(node) || ts.isCallExpression(node) ? node.expression : undefined
      const readingZone =
        factory &&
        ts.isPropertyAccessExpression(node.parent) &&
        node.parent.name.text === 'resolvedOptions'
      if (
        (factory &&
          !readingZone &&
          (/^Intl\.(?:DateTimeFormat|RelativeTimeFormat)$/.test(factory.getText(sf)) ||
            (ts.isPropertyAccessExpression(factory) &&
              (/^toLocale(?:Date|Time)String$/.test(factory.name.text) ||
                (factory.name.text === 'toLocaleString' &&
                  checker.getNonNullableType(checker.getTypeAtLocation(factory.expression)).symbol
                    ?.name === 'Date'))))) ||
        ((ts.isStringLiteralLike(node) || ts.isTemplateTail(node)) &&
          /(?:\d+\s*|^)(?:m|mins?|minutes?|h|hrs?|hours?|d|days?) ago$/i.test(node.text.trim()))
      ) {
        report(
          'time-format',
          location(node),
          'Use the shared Platform time formatter and supply raw dates'
        )
      }
    }
    if (inFileViewer && authoredCopy && (handRole(node) === 'alert' || isInlineNotice(node)))
      report(
        'alert-owner',
        location(node),
        'A file fills its page: raise a failure through FailureNotice, show a file it cannot draw as PreviewError, and put an action in the control bar through FileControls'
      )
    if (inPlatform && authoredCopy && isUnownedLoadFailure(node))
      reportFileOnce(
        'failure-owner',
        null,
        node,
        'Show a failed read through FailureNotice (or QueryFailure, or SettingsRead in Settings), which pairs it with Retry'
      )
    if (inPlatform && authoredCopy && hasAsciiEllipsis(node))
      reportFileOnce('copy-ellipsis', null, node, 'Write the ellipsis as … in product copy')
    const mismatch = inPlatform && authoredCopy && authoredData ? mismatchedIcon(node) : undefined
    if (mismatch)
      report(
        'icon-meaning',
        location(node),
        `${mismatch.label} takes the glyph it has everywhere, ${mismatch.expected}`
      )
    if (ownsProductCopy) {
      if (isHandConfirm(node) && !grants('CONFIRM_OWNERS', file))
        report(
          'confirm-owner',
          location(node),
          'Ask through AlertDialog, which owns the pending label, closes on success and shows a failure'
        )
      if (isHandBack(node) && file !== BACK_OWNER && !grants('BACK_OWNERS', file))
        report(
          'back-owner',
          location(node),
          'Go back through DirectoryBack on a page or DetailHeader in Settings, labelled with a bare noun'
        )
      if (!file.startsWith(SETTINGS_PARTS)) {
        if (isHandSave(node))
          report(
            'save-owner',
            location(node),
            'Commit a settings draft through SettingsSaveBar, which owns Discard, Save and the leave guard'
          )
        if (isSwitchInRow(node))
          report(
            'switch-row',
            location(node),
            'Put an on-or-off setting in SwitchRow, not a Switch in a SettingsRow'
          )
        if (isEmptyInSurface(node))
          report(
            'empty-in-surface',
            location(node),
            'Render a list of records as SettingsList, whose Section shows its `empty` line in place of rows'
          )
      }
      const role = handRole(node)
      if ((role === 'tab' || role === 'tablist') && !grants('TAB_OWNERS', file))
        report('tab-owner', location(node), `Use Tabs, which owns role=${role} and arrow keys`)
      if (role === 'alert' && !grants('ALERT_OWNERS', file))
        report(
          'alert-owner',
          location(node),
          "Show a failure through FailureNotice, which raises a notification outside a dialog, and a field's message through its error"
        )
      if (isNativeTitle(node))
        report(
          'native-title',
          location(node),
          'Show the full value through Tooltip or OverflowText'
        )
      if (authoredData && echoesNoResultsQuery(node))
        report(
          'copy-case',
          location(node),
          'Write no-results copy as No matching {noun}, without the query or “found”'
        )
      const titleCase = authoredData ? titleCaseWords(node) : []
      if (titleCase.length)
        report(
          'copy-case',
          location(node),
          `Write ${titleCase.join(', ')} in sentence case; a product, plan or brand name goes in PROPER_NOUNS or PROPER_PHRASES (scripts/platform-source-rules.ts)`
        )
    }
    if (
      inPlatformTree(file) &&
      authoredCopy &&
      !ownsFixtureBranch(file) &&
      isFixtureModeBranch(node)
    )
      reportFileOnce(
        'fixture-branch-in-view',
        'FIXTURE_BRANCH_VIEWS',
        node,
        'Branch on the fixture build only in a page, layout, settings registry or fixture; keep views prop-driven'
      )
    if (inPlatform && !ownsTimeLabels && isLoadingCopy(node)) {
      if (!grants('LOADING_COPY_OWNERS', file))
        report(
          'loading-copy',
          location(node),
          `Loading paints nothing: render no copy while the read is pending (${node.getText(sf).trim()})`
        )
    }
    if (
      inPlatform &&
      (owner || inRouteTree(file)) &&
      ts.isCallExpression(node) &&
      /^(?:(?:globalThis|window)\.)?setTimeout$/.test(node.expression.getText()) &&
      node.arguments[1] &&
      ts.isNumericLiteral(node.arguments[1])
    )
      report(
        'feedback-timing',
        location(node),
        'Use shared feedback expiry or a named timing policy'
      )
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier
      if (specifier && ts.isStringLiteral(specifier)) {
        checkImport(file, specifier.text, false, isTypesOnly(node))
        if (
          specifier.text === 'next/link' &&
          ts.isImportDeclaration(node) &&
          node.importClause?.name
        ) {
          primitives.add(node.importClause.name.text)
        }
        if (ts.isImportDeclaration(node) && /^@base-ui\/react(?:\/|$)/.test(specifier.text)) {
          const bindings = node.importClause?.namedBindings
          if (bindings && ts.isNamespaceImport(bindings)) primitives.add(bindings.name.text)
          else if (bindings) {
            for (const binding of bindings.elements) primitives.add(binding.name.text)
          }
        }
        if (ts.isImportDeclaration(node) && specifier.text.startsWith('@radix-ui/react-')) {
          const bindings = node.importClause?.namedBindings
          if (bindings && ts.isNamespaceImport(bindings)) primitives.add(bindings.name.text)
          if (specifier.text === '@radix-ui/react-popover') {
            tokens.add('--radix-popover-trigger-width')
            tokens.add('--radix-popover-content-available-height')
          }
        }
        if (
          ts.isImportDeclaration(node) &&
          node.importClause?.name &&
          specifier.text.endsWith('.module.css')
        ) {
          modules.set(
            node.importClause.name.text,
            resolveImport(file, specifier.text) ?? specifier.text
          )
        }
      }
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      const [specifier] = node.arguments
      if (specifier && ts.isStringLiteralLike(specifier))
        checkImport(file, specifier.text, node.expression.kind === ts.SyntaxKind.ImportKeyword)
    }
    if (
      inPlatform &&
      !file.startsWith('scripts/platform-e2e/') &&
      (ts.isStringLiteralLike(node) || ts.isJsxText(node)) &&
      /\b(?:in this preview|in preview mode|in this demo)\b/i.test(node.text)
    )
      report('product-copy', location(node), 'Keep development-mode messaging out of the product')
    if (inPlatform && ts.isJsxSpreadAttribute(node) && !ownsSvg(node.parent.parent))
      report('prop-spread', location(node), 'Pass named props explicitly')
    if (
      inPlatform &&
      !isSystem(file) &&
      ts.isCallExpression(node) &&
      node.arguments.length > 1 &&
      /^(?:React\.)?(?:cloneElement|createElement)$/.test(node.expression.getText(sf))
    )
      report('prop-spread', location(node), 'Render the component with its named props')
    if (inPlatform && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      const tag = node.tagName.getText(sf)
      if (programSource && inRouteTree(file)) checkDialog(node, location)
      if (
        tag === 'svg' &&
        !ownsSvg(node) &&
        !isCatalog(file) &&
        !node.attributes.properties.some(
          (attr) =>
            ts.isJsxAttribute(attr) &&
            ['aria-label', 'aria-labelledby'].includes(attr.name.getText(sf))
        )
      ) {
        report(
          'icon-owner',
          location(node),
          'Use Icon for interface glyphs; give an original data graphic an accessible name'
        )
      }
      if (tag === 'select')
        report('native-picker', location(node), 'Use the shared Platform value picker')
      const native = /^[a-z][\w-]*$/.test(tag) || (owner && primitives.has(tag.split('.')[0]))
      if (
        tag === 'style' ||
        (tag === 'link' &&
          node.attributes.properties.some((prop) => {
            if (!ts.isJsxAttribute(prop) || prop.name.getText(sf) !== 'rel') return false
            const value =
              prop.initializer && ts.isJsxExpression(prop.initializer)
                ? prop.initializer.expression
                : prop.initializer
            return (
              !value ||
              !ts.isStringLiteralLike(value) ||
              value.text.toLowerCase().split(/\s+/).includes('stylesheet')
            )
          }))
      )
        report('consumer-style', location(node), 'Load styles through the isolated CSS owners')

      for (const prop of node.attributes.properties) {
        if (!ts.isJsxAttribute(prop)) continue
        const attr = prop.name.getText(sf)
        if (['style', 'css', 'sx', 'className'].includes(attr)) {
          const expr =
            prop.initializer && ts.isJsxExpression(prop.initializer) && prop.initializer.expression
          const isLocalClass = (value: ts.Expression): boolean =>
            ((ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) &&
              ts.isIdentifier(value.expression) &&
              modules.has(value.expression.text)) ||
            (ts.isConditionalExpression(value) &&
              isLocalClass(value.whenTrue) &&
              isLocalClass(value.whenFalse)) ||
            (ts.isTemplateExpression(value) &&
              value.templateSpans.every((span) => isLocalClass(span.expression)))
          const localClass = expr && isLocalClass(expr)
          if (native && owner && localClass && expr && ts.isPropertyAccessExpression(expr)) {
            const fn = ts.findAncestor(node, ts.isFunctionDeclaration)
            if (fn?.name && variants[fn.name.text]) {
              const key = `${modules.get(expr.expression.getText(sf))}.${expr.name.text}`
              const owners = classOwners.get(key) ?? new Set<string>()
              owners.add(fn.name.text)
              classOwners.set(key, owners)
            }
          }
          const calendarPlacement =
            file === CALENDAR_DAY &&
            native &&
            attr === 'style' &&
            expr &&
            ts.isObjectLiteralExpression(expr) &&
            expr.properties.every(
              (property) =>
                ts.isPropertyAssignment(property) &&
                (property.name.getText(sf) === 'visibility' ||
                  (property.name.getText(sf) === 'gridRow' &&
                    ts.isCallExpression(property.initializer) &&
                    property.initializer.expression.getText(sf) === 'timeSlot'))
            )
          if (
            !calendarPlacement &&
            !(file.startsWith(COLUMN_WIDTH_OWNER) && attr === 'style') &&
            !(native && attr === 'className' && owner && localClass) &&
            !(ownsSvg(node) && attr === 'className')
          ) {
            report('consumer-style', location(prop), `${tag}.${attr}: pass a named variant`)
          }
        }
        if (
          (!owner || !native) &&
          /^(?:data-(?:type(?:-light|-dark)?|elevation|material|recipe|paper-recipe|platform-ui|theme|variant|size|organization|density|axis|edges)|fill|stroke)$/.test(
            attr
          )
        ) {
          report('consumer-style', location(prop), attr)
        }
      }
    }
    if (programSource && inPlatform) {
      if (
        (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) &&
        node.name.text.endsWith('Props')
      ) {
        checkProps(node.name.text.slice(0, -5), node, file, owner)
      } else if (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) {
        const fn = ts.isFunctionDeclaration(node)
          ? node
          : node.initializer &&
              (ts.isFunctionExpression(node.initializer) || ts.isArrowFunction(node.initializer))
            ? node.initializer
            : undefined
        if (fn && node.name && ts.isIdentifier(node.name)) {
          const name = node.name.text
          if (owner && ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export)
            exportedOwners.add(name)
          if (/^[A-Z]/.test(name) && fn.parameters[0])
            checkProps(name, fn.parameters[0], file, owner)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
}
const EMCN_IMPORT = /^@sim\/emcn(?:-platform)?(?:\/|$)/
const STYLE_ATTRIBUTES = new Set(['style', 'css', 'sx', 'className'])
/** The data attributes an EMCN component sets from its own variants, which no consumer passes. */
const VARIANT_ATTRIBUTE =
  /^(?:data-(?:type(?:-light|-dark)?|elevation|material|recipe|paper-recipe|platform-ui|theme|variant|size|organization|density|axis|edges)|fill|stroke)$/
/**
 * EMCN is frozen everywhere it is consumed, not only in the Platform: outside the Platform tree
 * (which keeps its stricter rules above), an element whose tag is an `@sim/emcn` or
 * `@sim/emcn-platform` import takes only its named props, so `prop-spread` fails a spread (or a
 * `createElement`/`cloneElement` of it) and `consumer-style` a style override or variant attribute.
 * A file that predates this is listed in `EMCN_CONSUMER_OVERRIDES` with its reason.
 */
function checkEmcnConsumer(file: string, content: string) {
  if (!content.includes('@sim/emcn')) return
  const sf = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const imported = new Set<string>()
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue
    const specifier = statement.moduleSpecifier
    if (!ts.isStringLiteral(specifier) || !EMCN_IMPORT.test(specifier.text)) continue
    const clause = statement.importClause
    if (clause?.name) imported.add(clause.name.text)
    const bindings = clause?.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) imported.add(bindings.name.text)
    else if (bindings) for (const binding of bindings.elements) imported.add(binding.name.text)
  }
  if (!imported.size) return
  const fail = (rule: string, node: ts.Node, message: string) => {
    if (grants('EMCN_CONSUMER_OVERRIDES', file)) return
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
    report(rule, `${file}:${line}`, message)
  }
  const isEmcn = (node: ts.Node) => imported.has(node.getText(sf).split('.')[0])
  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf)
      if (isEmcn(node.tagName)) {
        for (const prop of node.attributes.properties) {
          if (ts.isJsxSpreadAttribute(prop))
            fail('prop-spread', prop, `<${tag}> is EMCN: pass its named props explicitly`)
          else if (STYLE_ATTRIBUTES.has(prop.name.getText(sf)))
            fail(
              'consumer-style',
              prop,
              `${tag}.${prop.name.getText(sf)}: EMCN owns its appearance; pass a named variant`
            )
          else if (VARIANT_ATTRIBUTE.test(prop.name.getText(sf)))
            fail('consumer-style', prop, `${tag}.${prop.name.getText(sf)}: pass a named variant`)
        }
      }
    }
    if (
      ts.isCallExpression(node) &&
      node.arguments.length > 1 &&
      /^(?:React\.)?(?:cloneElement|createElement)$/.test(node.expression.getText(sf)) &&
      isEmcn(node.arguments[0])
    )
      fail('prop-spread', node, 'Render the EMCN component with its named props')
    ts.forEachChild(node, visit)
  }
  visit(sf)
}
for (const file of listedFiles) {
  if (/\.[jt]sx$/.test(file) && !inPlatformTree(file) && !isSystem(file))
    checkEmcnConsumer(file, readFileSync(path.join(app, file), 'utf8'))
}
for (const file of sourceFiles) {
  if (packageSources.some((owner) => file.startsWith(`${owner}features/`)))
    report('feature-owner', file, 'Colocate product UI in the owning route’s _components directory')
  if (
    (packageSources.some(
      (owner) =>
        file.startsWith(`${owner}components/`) &&
        !file.slice(`${owner}components/`.length).includes('/')
    ) &&
      !file.endsWith('/index.ts')) ||
    (inRouteTree(file) && /\/_components\/[^/]+\.module\.css$/.test(file))
  )
    report(
      'component-folder',
      file,
      'Colocate the component and its CSS in their owning family folder'
    )
  const source = read(file)
  if (
    /\.tsx?$/.test(file) &&
    !/\.test\.tsx?$/.test(file) &&
    (inPlatformTree(file) || isSystem(file)) &&
    !isCatalog(file) &&
    !keepsOwnStyling(file)
  )
    for (const match of source.matchAll(/['"](T\d{3})['"]/g))
      typeUses.push({
        location: `${file}:${source.slice(0, match.index).split('\n').length}`,
        code: match[1] ?? '',
      })
  if (!file.endsWith('.css')) checkJs(file, source)
  else if (inPlatformTree(file) || isSystem(file)) {
    const sheet = postcss.parse(source, { from: file })
    sheets.set(file, sheet)
    if (file.startsWith(WORKFLOW_CANVAS))
      sheet.walkDecls(/^--/, (decl) => {
        workflowCanvasTokens.add(decl.prop)
      })
    if (isFoundation(file) || file === 'app/(product)/_styles/bootstrap.css')
      sheet.walkDecls(/^--/, (decl) => {
        tokens.add(decl.prop)
        if (file === REGISTRY) registryTokens.add(decl.prop)
        if (file === REGISTRY && decl.prop.startsWith('--breakpoint-'))
          breakpointWidths.add(cssPixels(decl.value))
        if (file === REGISTRY || !tokenValues.has(decl.prop)) tokenValues.set(decl.prop, decl.value)
        if (decl.parent?.type === 'atrule' && decl.parent.name === 'theme')
          themeTokens.add(decl.prop)
      })
  } else if (
    source.includes('platform') ||
    /\(product\)\/_(?:lib|fixtures|styles)\//.test(source)
  ) {
    const sheet = postcss.parse(source, { from: file })
    sheet.walkAtRules('import', (rule) => {
      const specifier = rule.params.match(/['"]([^'"]+)['"]/)?.[1]
      if (specifier) checkImport(file, specifier)
    })
    sheet.walkDecls('composes', (decl) => {
      const specifier = decl.value.match(/\bfrom\s+['"]([^'"]+)['"]/)?.[1]
      if (specifier) checkImport(file, specifier)
    })
  }
}
/**
 * Field data the Platform renders that lives outside its tree: the credential descriptors behind its
 * connect dialogs, the OAuth client settings they ask for, and the generator of its integration
 * catalog. A `hint` written there reaches a Platform field as surely as one written in a view.
 */
const HINT_DATA_MODULES: ReadonlySet<string> = new Set([
  'lib/credentials/client-credential-accounts/descriptors.ts',
  'lib/credentials/config-service-accounts/descriptors.ts',
  'lib/credentials/token-service-accounts/descriptors.ts',
  'lib/oauth/oauth.ts',
  '../../scripts/platform-integration-connections.ts',
])
const HELPER_COPY_MESSAGES: Record<HelperCopyKind, string> = {
  'field-hint': 'A field has no hint line',
  'data-hint': 'Field data carries no hint',
}
/**
 * `helper-copy`: a field says what it needs in its own label, placeholder or options, never in a
 * second line beneath. A dialog, settings row or page header keeps its description, as Paper
 * designs it. A line that must stay (a one-time
 * secret warning, a consequence nothing else can show) is named in `HELPER_COPY_OWNERS` as
 * `<file>#<label, title or field id>` with its reason.
 */
function checkHelperCopy(file: string) {
  const content = read(file)
  const source = ts.createSourceFile(
    file,
    content,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  for (const { kind, node, subject } of helperCopy(source)) {
    const entry = `${file}#${subject}`
    if (grants('HELPER_COPY_OWNERS', entry)) continue
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    report(
      'helper-copy',
      `${file}:${line}`,
      `${HELPER_COPY_MESSAGES[kind]}: bake it into the placeholder, label or option, or delete it. A line that must stay goes in HELPER_COPY_OWNERS as ${entry} with its reason`
    )
  }
}
for (const file of listedFiles) {
  if (
    /\.tsx?$/.test(file) &&
    !/\.test\.tsx?$/.test(file) &&
    !file.startsWith('scripts/platform-e2e/') &&
    (inRouteTree(file) || inDataLayer(file) || HINT_DATA_MODULES.has(file))
  )
    checkHelperCopy(file)
}
/**
 * The type masters that are the registry's type styles: one of its four sizes on its own leading,
 * set plainly or with its tight tracking (docs/platform-brief.md L259–267). Every size takes the
 * regular weight; medium is the header weight, so it sets only lg and xl (L225, L259).
 */
function registryTypeMasters() {
  const resolve = (value: string, depth = 0): string =>
    depth > 8
      ? value
      : value.replace(/var\((--[\w-]+)\)/g, (match, name: string) => {
          const next = tokenValues.get(name)
          return next === undefined ? match : resolve(next, depth + 1)
        })
  const step = (name: string) =>
    `${resolve(`var(--text-${name})`)} / ${resolve(`var(--leading-${name})`)}`
  const regular = resolve('var(--font-weight-regular)')
  const medium = resolve('var(--font-weight-medium)')
  const styles = new Set([
    ...['sm', 'base', 'lg', 'xl'].map((name) => `${regular} ${step(name)}`),
    ...['lg', 'xl'].map((name) => `${medium} ${step(name)}`),
  ])
  const tracking = ['normal', resolve('var(--tracking-tight)')]
  const masters = new Set<string>()
  for (const [file, sheet] of sheets) {
    if (!isFoundation(file)) continue
    sheet.walkRules((rule) => {
      const declarations = rule.nodes.filter((node) => node.type === 'decl')
      const font = declarations.find((node) => node.prop === 'font')
      if (!font) return
      const spacing = declarations.find((node) => node.prop === 'letter-spacing')
      const [weight, size, slash, leading] = resolve(font.value).split(/\s+/)
      if (
        slash === '/' &&
        styles.has(`${weight} ${size} / ${leading}`) &&
        (!spacing || tracking.includes(resolve(spacing.value)))
      )
        for (const [, code] of rule.selector.matchAll(/data-type="(T\d{3})"/g))
          masters.add(code ?? '')
    })
  }
  return masters
}
const typeMasters = registryTypeMasters()

/**
 * Two registry names of one category (the name's first word: padding, gap, color, …) that hold the
 * same value in every theme are one value with two names (`duplicate-token`). A coincidence across
 * categories (a radius and a padding), a value that differs in another theme, and a derived name (an
 * expression of other names) are each their own decision, so they may share a value.
 */
function checkDuplicateTokens(file: string, sheet: postcss.Root) {
  const values = new Map<string, Map<string, string>>()
  const lines = new Map<string, number>()
  sheet.walkDecls(/^--/, (decl) => {
    const scope: string[] = []
    for (let node = decl.parent; node && node.type !== 'root'; node = node.parent)
      scope.unshift(
        node.type === 'rule'
          ? (node as postcss.Rule).selector
          : `@${(node as postcss.AtRule).name} ${(node as postcss.AtRule).params}`
      )
    const byScope = values.get(decl.prop) ?? new Map<string, string>()
    if (!values.has(decl.prop)) lines.set(decl.prop, decl.source?.start?.line ?? 1)
    byScope.set(scope.join(' '), decl.value.replace(/\s+/g, ' ').trim().toLowerCase())
    values.set(decl.prop, byScope)
  })
  const scopes = [...new Set([...values.values()].flatMap((byScope) => [...byScope.keys()]))]
  const base = scopes[0] ?? ''
  const first = new Map<string, string>()
  for (const [name, byScope] of values) {
    const value = byScope.get(base)
    if (value === undefined || /var\(|calc\(/.test(value)) continue
    const themes = scopes.map((scope) => byScope.get(scope) ?? value).join('\u0000')
    const key = `${name.slice(2).split('-')[0]}\u0000${themes}`
    const original = first.get(key)
    if (original)
      report(
        'duplicate-token',
        `${file}:${lines.get(name)}`,
        `${name} holds ${original}'s value in every theme: keep one name`
      )
    else first.set(key, name)
  }
}
const registrySheet = sheets.get(REGISTRY)
if (registrySheet) checkDuplicateTokens(REGISTRY, registrySheet)

const registryMirrorFile = `${shared}styles/registry.ts`
if (existsSync(path.join(app, REGISTRY)) && existsSync(path.join(app, registryMirrorFile))) {
  const expected = registryMirror(read(REGISTRY))
  if (read(registryMirrorFile) !== expected)
    report(
      'registry-mirror',
      registryMirrorFile,
      'The numeric mirror no longer matches system.css: run bun scripts/sync-registry.ts'
    )
}
for (const { location, code } of typeUses)
  if (!typeMasters.has(code))
    report('type-scale', location, `${code} is not one of the registry's type styles`)

for (const [file, sheet] of sheets) checkCss(file, sheet)
for (const row of evidence) {
  if (
    !exportedOwners.has(row.owner) ||
    (row.owner === 'ComponentRecipe' && !Object.hasOwn(recipes, row.key))
  ) {
    report('recipe-owner', evidencePath, `${row.key} has no implementation for ${row.owner}`)
  }
}
for (const [name, props] of Object.entries(variants)) {
  for (const prop of Object.keys(props)) {
    if (!declarations.has(`${name}.${prop}`))
      report('variant-declaration', variantsPath, `${name}.${prop} has no component declaration`)
  }
}
const usage = productUsage(app, program)
for (const key of usage.recipes) {
  for (const child of Object.values(recipes[key]?.slots ?? {})) {
    if (keys.has(child)) usage.recipes.add(child)
  }
}
for (const [name, props] of Object.entries(variants)) {
  for (const [prop, choices] of Object.entries(props)) {
    for (const [value, ids] of Object.entries(choices)) {
      const id = `${name}.${prop}=${value}`
      if (!usage.variants.has(id) && !ids.some((key) => usage.recipes.has(key))) {
        report('code-use', variantsPath, `${id}: no consumer reachable from a product page`)
      }
    }
  }
}
checkSeamClosure()
checkFixtureReach()

for (const finding of allowlistReasonFindings(allowlists))
  report('allowlist-reason', 'scripts/platform-allowlists.ts', finding)
for (const finding of staleAllowlistFindings(allowlists, consulted))
  report('stale-allowlist', 'scripts/platform-allowlists.ts', finding)

function compareRendered(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}
if (findings.size) {
  process.stderr.write(`${[...findings.keys()].sort(compareRendered).join('\n')}\n`)
  const rules = [...new Set([...findings.values()].map(({ rule }) => rule))].sort(compareRendered)
  process.stderr.write(
    `\nWhere each rule is documented:\n${rules.map((rule) => `  ${rule}: ${ruleDocumentation(root, rule)}`).join('\n')}\n`
  )
  process.exitCode = 1
} else {
  process.stdout.write(
    `Platform design passed (${keys.size} reachable Paper keys, ${tokens.size} foundation tokens).\n`
  )
}
