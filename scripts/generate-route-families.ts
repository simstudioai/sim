/**
 * The route families: every page under `apps/sim/app`, spelled as the URL pattern its directory
 * names (`/workspace/[workspaceId]/settings/[section]`, route groups dropped). Browser telemetry
 * reports a navigation's route family instead of its path, and the telemetry route accepts only
 * these values, so no id, name or token in a URL ever leaves the browser.
 *
 *   bun run generate:route-families   # rewrite the list
 *   bun run check:route-families      # fail when the checked-in list is stale (check:audits)
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const APP_DIR = path.join(ROOT, 'apps/sim/app')
const OUTPUT = path.join(ROOT, 'apps/sim/lib/telemetry/route-families.generated.ts')
const PAGE_FILE = /^page\.(tsx|ts|jsx|js|mdx)$/

function pageDirectories(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      // API handlers are not pages; private folders (`_shell`) are not routable.
      if (entry.name === 'api' || entry.name.startsWith('_')) continue
      pageDirectories(path.join(dir, entry.name), out)
    } else if (PAGE_FILE.test(entry.name)) {
      out.push(dir)
    }
  }
  return out
}

function routeFamily(dir: string): string {
  const segments = path.relative(APP_DIR, dir).split(path.sep)
  const unsupported = segments.find(
    (segment) => segment.startsWith('@') || /^\(\.+\)/.test(segment)
  )
  if (unsupported) {
    throw new Error(
      `${path.relative(ROOT, dir)}: parallel and intercepting routes (${unsupported}) need their own route-family rule`
    )
  }
  return `/${segments.filter((segment) => segment !== '' && !/^\(.*\)$/.test(segment)).join('/')}`
}

const families = [...new Set(pageDirectories(APP_DIR).map(routeFamily))].sort()

function render(): string {
  return `/**
 * GENERATED — do not edit. Source of truth: the page files under apps/sim/app.
 * Regenerate with \`bun run generate:route-families\`; \`check:route-families\` fails on drift.
 */

export const ROUTE_FAMILIES = [
${families.map((family) => `  '${family}',`).join('\n')}
] as const
`
}

/** Formatted by biome before writing or comparing, so the checked-in file never disagrees with it. */
function formatted(source: string): string {
  const result = Bun.spawnSync(['bunx', 'biome', 'format', '--stdin-file-path', OUTPUT], {
    stdin: Buffer.from(source),
    cwd: ROOT,
  })
  if (result.exitCode !== 0) {
    throw new Error(`biome format failed: ${result.stderr.toString()}`)
  }
  return result.stdout.toString()
}

const content = formatted(render())
if (process.argv.includes('--check')) {
  const current = fs.existsSync(OUTPUT) ? fs.readFileSync(OUTPUT, 'utf8') : ''
  if (current !== content) {
    console.error(
      `Route families are stale: ${path.relative(ROOT, OUTPUT)} does not match the pages under apps/sim/app. Run: bun run generate:route-families`
    )
    process.exit(1)
  }
  console.log(`Route families are up to date (${families.length} pages).`)
} else {
  fs.writeFileSync(OUTPUT, content)
  console.log(`Wrote ${path.relative(ROOT, OUTPUT)} (${families.length} pages).`)
}
