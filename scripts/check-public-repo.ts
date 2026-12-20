#!/usr/bin/env bun
/**
 * Keeps material that must not be published out of this public repository.
 *
 * Two kinds of finding, each found by hand once and removed:
 * - A font file with no license of its own beside it. Commercial typefaces are licensed for use,
 *   not redistribution, and committing one here publishes it. A font ships here only with its
 *   license in the same folder, named after the font's family (`geist-LICENSE.txt` for
 *   `Geist-Medium.ttf`, `SeasonSans-LICENSE.txt` for `SeasonSansUprightsVF.woff2`), so one
 *   family's license never vouches for another's file.
 * - A reference to private infrastructure: an internal hostname or a hosted resource name.
 *   Describe the deployment with placeholders (`http://site.internal:8080`, `<env>`).
 *
 * Findings that predate this check, and can't be fixed without a decision outside the code, are
 * recorded in `scripts/check-public-repo.baseline.json`. It only shrinks: a new finding fails, and
 * so does a baseline entry that no longer matches anything, so it can't keep hiding a fixed one.
 * After removing a finding, run with `--update` to drop it from the baseline; `--update` never
 * adds an entry.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dir, '..')
const BASELINE_PATH = path.join(ROOT, 'scripts/check-public-repo.baseline.json')

const FONT_FILE = /\.(?:ttf|otf|woff2?)$/i
const LICENSE_FILE = /(?:license|ofl)/i

/** Internal DNS names and hosted resource names; public product hosts (`*.sim.ai`) are fine. */
const PRIVATE_INFRASTRUCTURE = [
  /\b[\w-]+\.sim\.internal\b/,
  /\binternal\.simstudio\.ai\b/,
  /\bsim-(?:production|staging|dev)-us-(?:east|west)-\d\b/,
]

/** Lockfiles, generated bundles and binary assets, which can't carry an authored reference. */
const SKIPPED_TEXT =
  /(?:\.lock|\.lockb|\.(?:png|jpe?g|gif|webp|ico|svg|pdf|ttf|otf|woff2?|mp4|zip))$/i

interface Baseline {
  unlicensedFonts: string[]
  privateInfrastructure: string[]
}

function listTrackedFiles(): string[] {
  const listed = spawnSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (listed.status !== 0) {
    console.error(`Public-repo audit failed: \`git ls-files\` exited ${listed.status}.`)
    process.exit(1)
  }
  return listed.stdout.split('\0').filter((file) => file.length > 0)
}

/** The file name up to its first `-`, `_` or `.`, case kept: `Geist-Medium.ttf` is `Geist`. */
function fileStem(file: string): string {
  return path.basename(file).split(/[-_.]/)[0]
}

/**
 * Whether `license` names the family of `font`. The license's stem is the family: it covers a font
 * whose stem is the same name, or starts with it at a capital (`SeasonSans` covers
 * `SeasonSansUprightsVF`), never a longer lowercase word (`sim` doesn't cover `simple`).
 */
function licenseCoversFont(license: string, font: string): boolean {
  const family = fileStem(license).toLowerCase()
  if (!family || LICENSE_FILE.test(family)) return false
  const stem = fileStem(font)
  if (stem.toLowerCase() === family) return true
  const next = stem.charAt(family.length)
  return stem.toLowerCase().startsWith(family) && next !== next.toLowerCase()
}

function findUnlicensedFonts(files: string[]): string[] {
  const licensesByFolder = new Map<string, string[]>()
  for (const file of files) {
    if (!LICENSE_FILE.test(path.basename(file))) continue
    const folder = path.dirname(file)
    licensesByFolder.set(folder, [...(licensesByFolder.get(folder) ?? []), path.basename(file)])
  }
  return files.filter((file) => {
    if (!FONT_FILE.test(file)) return false
    const licenses = licensesByFolder.get(path.dirname(file)) ?? []
    return !licenses.some((license) => licenseCoversFont(license, file))
  })
}

async function findPrivateInfrastructure(files: string[]): Promise<string[]> {
  const offenders: string[] = []
  for (const file of files) {
    if (SKIPPED_TEXT.test(file) || file === path.relative(ROOT, BASELINE_PATH)) continue
    const source = Bun.file(path.join(ROOT, file))
    if (!(await source.exists())) continue
    const text = await source.text()
    if (PRIVATE_INFRASTRUCTURE.some((pattern) => pattern.test(text))) offenders.push(file)
  }
  return offenders
}

const files = listTrackedFiles()
const current: Baseline = {
  unlicensedFonts: findUnlicensedFonts(files).sort(),
  privateInfrastructure: (await findPrivateInfrastructure(files)).sort(),
}

let baseline = (await Bun.file(BASELINE_PATH).json()) as Baseline

if (process.argv.includes('--update')) {
  const shrunk: Baseline = {
    unlicensedFonts: baseline.unlicensedFonts.filter((file) =>
      current.unlicensedFonts.includes(file)
    ),
    privateInfrastructure: baseline.privateInfrastructure.filter((file) =>
      current.privateInfrastructure.includes(file)
    ),
  }
  await Bun.write(BASELINE_PATH, `${JSON.stringify(shrunk, null, 2)}\n`)
  // Keep the committed file a `bun fmt` fixed point, so `format:check` accepts what this writes.
  spawnSync(process.execPath, ['fmt', BASELINE_PATH], { cwd: ROOT, stdio: 'ignore' })
  console.log(`Public-repo baseline rewritten without fixed findings (${BASELINE_PATH}).`)
  baseline = shrunk
}
const failures: string[] = []
for (const key of ['unlicensedFonts', 'privateInfrastructure'] as const) {
  const known = new Set(baseline[key])
  const found = new Set(current[key])
  for (const file of current[key]) {
    if (!known.has(file)) failures.push(`  new ${key}: ${file}`)
  }
  for (const file of baseline[key]) {
    if (!found.has(file)) failures.push(`  fixed but still in the baseline (${key}): ${file}`)
  }
}

if (failures.length > 0) {
  console.error(
    `Public-repo audit failed:\n\n${failures.join('\n')}\n\n` +
      '  A font needs its own license beside it, named after its family (geist-LICENSE.txt for Geist-*.ttf);\n' +
      '  a font licensed only for use, not redistribution, does not belong in this repository.\n' +
      '  Replace internal hostnames and hosted resource names with placeholders.\n' +
      '  If you removed a finding, run `bun run scripts/check-public-repo.ts --update`.'
  )
  process.exit(1)
}

console.log(
  `Public-repo audit passed (${files.length} files; ${current.unlicensedFonts.length + current.privateInfrastructure.length} baselined).`
)
