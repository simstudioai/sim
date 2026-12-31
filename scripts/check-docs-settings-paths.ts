#!/usr/bin/env bun
/**
 * Keeps the settings paths the docs tell readers to open in step with the app's labels.
 *
 * A docs page names a place in Sim as a bold path: `**Settings → Preferences → Authorized apps**`.
 * When a section, tab or row is renamed or removed, the path keeps naming the old label and the
 * reader is sent somewhere that does not exist; nothing else ties the two together. So every
 * segment after `Settings` in a bold `**Settings → …**` path in `apps/docs/content/docs/**.mdx`
 * must name something the app shows. The first segment is a section of the settings registry: a
 * `label` literal inside one of the {@link SECTION_REGISTRIES} in {@link SECTION_SOURCE}. A sidebar
 * group's `title` (Personal, Organization, Enterprise, …) or a plane's shell label is a heading, not
 * a step, so a path that names one (`**Settings → Organization → Members**`) fails: the reader
 * never clicks it.
 * Every segment must appear as a string literal, or as the text of a JSX element, in a source that renders
 * settings ({@link LABEL_SOURCES}): the settings registry and pages, the enterprise features they
 * mount, the desktop app's own settings, and the registries whose names settings lists show
 * (search sources, OAuth providers, managed connectors).
 *
 * Not read: `integrations/**` and `knowledgebase/connectors.mdx`, whose paths are the third-party
 * apps' own settings, and the {@link THIRD_PARTY} paths elsewhere, each with its app. Only a bold
 * path that opens with `Settings` is read, so `**Devices → Chrome → Settings**` is not.
 *
 * Fix the docs to the label the app shows now (or the app, when the label regressed). There is no
 * baseline.
 *
 * Usage: bun run check:docs-settings-paths
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DOCS = 'apps/docs/content/docs/'

/** Docs whose settings paths describe another product's settings. */
const EXCLUDED_DOCS = [
  /^apps\/docs\/content\/docs\/integrations\//,
  /\/knowledgebase\/connectors\.mdx$/,
]

/** Paths (after `Settings → `) outside the excluded docs that are another app's settings. */
const THIRD_PARTY: Record<string, string> = {
  'search/flow.mdx|API & MCP': "Flow Engineering's own settings",
  'search/sim-links.mdx|Search engine → Manage search engines and site search':
    "Chrome's own settings",
}

/** The settings registry's module: its sections are the only places a path can open on. */
export const SECTION_SOURCE = 'apps/sim/components/settings/navigation.ts'

/** The declarations in {@link SECTION_SOURCE} that list sections; any other `label` is chrome. */
const SECTION_REGISTRIES = ['SETTINGS_SECTION_REGISTRY', 'ORGANIZATION_ONLY_SECTION_ITEMS']

/** The sources whose labels a settings path can name. */
const LABEL_SOURCES = [
  /^apps\/sim\/components\/settings\//,
  /^apps\/sim\/components\/access-requests\//,
  /^apps\/sim\/app\/workspace\/\[workspaceId\]\/settings\//,
  /^apps\/sim\/app\/o\/\[organizationId\]\/settings\//,
  /^apps\/sim\/ee\//,
  /^apps\/desktop\/src\//,
  /^apps\/sim\/connectors\/[^/]+\/meta\.ts$/,
  /^apps\/sim\/lib\/oauth\/oauth\.ts$/,
  /^apps\/sim\/lib\/credential-groups\/managed-mcp-connectors\.ts$/,
]

const SECTION_LABEL = /\blabel: '([^'\n]+)'/g

/**
 * The section names the {@link SECTION_REGISTRIES} declare: the `label` literals from each
 * registry's declaration to its closing bracket at column 0. Group titles and plane chrome sit
 * outside them. A missing registry throws, so a rename cannot silently empty the set.
 */
export function sectionLabelsIn(source: string): string[] {
  return SECTION_REGISTRIES.flatMap((name) => {
    const start = source.search(new RegExp(`^(export )?const ${name}\\b`, 'm'))
    if (start === -1) throw new Error(`${SECTION_SOURCE} no longer declares ${name}`)
    const body = source.slice(source.indexOf('\n', start) + 1)
    const end = body.search(/^[\]}]/m)
    const block = end === -1 ? body : body.slice(0, end)
    return [...block.matchAll(SECTION_LABEL)].map((match) => match[1])
  })
}

const SETTINGS_PATH = /\*\*Settings → ([^*\n]+)\*\*/g
const LITERAL = /'([^'\n]+)'|"([^"\n]+)"|`([^`$\n]+)`|>\s*([^<>{}\n]+?)\s*</g

/** Every string literal and JSX text in `source`, trimmed. */
export function labelsIn(source: string): string[] {
  return [...source.matchAll(LITERAL)].map((match) =>
    (match[1] ?? match[2] ?? match[3] ?? match[4]).trim()
  )
}

export interface PathFinding {
  line: number
  path: string
  missing: string[]
}

/** The bold settings paths in one docs page with a segment no settings source labels. */
export function findStalePaths(
  docPath: string,
  mdx: string,
  labels: ReadonlySet<string>,
  sections: ReadonlySet<string>
): PathFinding[] {
  const relative = docPath.startsWith(DOCS) ? docPath.slice(DOCS.length) : docPath
  const findings: PathFinding[] = []
  mdx.split('\n').forEach((text, index) => {
    for (const match of text.matchAll(SETTINGS_PATH)) {
      const settingsPath = match[1].trim()
      if (`${relative}|${settingsPath}` in THIRD_PARTY) continue
      const segments = settingsPath.split(' → ').map((segment) => segment.trim())
      const missing = segments.filter((segment, position) =>
        position === 0 ? !sections.has(segment) : !labels.has(segment)
      )
      if (missing.length) findings.push({ line: index + 1, path: settingsPath, missing })
    }
  })
  return findings
}

function main(): void {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  }).split('\n')
  const labels = new Set<string>()
  for (const file of files) {
    if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue
    if (!LABEL_SOURCES.some((source) => source.test(file))) continue
    for (const label of labelsIn(readFileSync(path.join(ROOT, file), 'utf8'))) labels.add(label)
  }
  const sections = new Set(sectionLabelsIn(readFileSync(path.join(ROOT, SECTION_SOURCE), 'utf8')))
  const docs = files.filter(
    (file) =>
      file.startsWith(DOCS) &&
      file.endsWith('.mdx') &&
      !EXCLUDED_DOCS.some((pattern) => pattern.test(file))
  )
  const findings = docs.flatMap((doc) =>
    findStalePaths(doc, readFileSync(path.join(ROOT, doc), 'utf8'), labels, sections).map(
      (finding) => ({
        doc,
        ...finding,
      })
    )
  )
  if (findings.length === 0) {
    console.log(
      `✓ check-docs-settings-paths: ${docs.length} docs pages, every settings path resolves`
    )
    return
  }
  console.error('✗ check-docs-settings-paths: docs name settings labels the app does not show\n')
  for (const finding of findings) {
    console.error(
      `    ${finding.doc}:${finding.line}  Settings → ${finding.path}  (no label: ${finding.missing.join(', ')})`
    )
  }
  console.error(
    "\nRewrite the path to the labels the app shows now. Another product's settings path outside integrations/ goes in THIRD_PARTY in scripts/check-docs-settings-paths.ts, with its app."
  )
  process.exit(1)
}

if (import.meta.main) main()
