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
const LICENSE_FILE = /(?:license|licence|ofl)/i
const LICENSE_WORD = /^(?:license|licence|ofl)$/

/** Words a font file name adds after its family for weight, width or format. */
const STYLE_WORD =
  /^(?:\d{3}|variable|vf|regular|normal|book|roman|upright|uprights|italic|oblique|thin|hairline|(?:extra|ultra)?light|medium|(?:semi|demi|extra|ultra)?bold|black|heavy)$/

/** Internal DNS names and hosted resource names; public product hosts (`*.sim.ai`) are fine. */
const PRIVATE_INFRASTRUCTURE = [
  /\b[\w-]+\.sim\.internal\b/gi,
  /\binternal\.simstudio\.ai\b/gi,
  /\bsim-(?:production|staging|dev)-us-(?:east|west)-\d\b/gi,
]

/** Lockfiles and binary assets, which can't carry an authored reference. SVG is text and is read. */
const SKIPPED_TEXT = /(?:\.lock|\.lockb|\.(?:png|jpe?g|gif|webp|ico|pdf|ttf|otf|woff2?|mp4|zip))$/i

/**
 * Each finding is a font file path, or `path: matched text` for an infrastructure reference, so a
 * baselined file can't hide a second reference added to it. A repeated reference is listed once
 * per occurrence.
 */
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

/** `SeasonSansUprightsVF.woff2` is `season sans uprights vf`; `geist-mono-LICENSE.txt` is `geist mono license`. */
function nameWords(file: string): string[] {
  const name = path.basename(file).replace(/\.[^.]+$/, '')
  return (name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? []).map((word) => word.toLowerCase())
}

/**
 * Whether `license` is `font`'s own license: the words before `license` name the family, and the
 * font's name is that family plus only style words. `geist-LICENSE.txt` covers `Geist-Medium.ttf`
 * but not `geist-mono-variable.woff2`, and `SeasonSans-LICENSE.txt` covers
 * `SeasonSansUprightsVF.woff2`. A bare `LICENSE` or `OFL.txt` names no family and covers nothing.
 */
function licenseCoversFont(license: string, font: string): boolean {
  const licenseWords = nameWords(license)
  const end = licenseWords.findIndex((word) => LICENSE_WORD.test(word))
  const family = end === -1 ? licenseWords : licenseWords.slice(0, end)
  if (family.length === 0) return false
  const words = nameWords(font)
  return (
    family.every((word, index) => words[index] === word) &&
    words.slice(family.length).every((word) => STYLE_WORD.test(word))
  )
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
  const findings: string[] = []
  for (const file of files) {
    if (SKIPPED_TEXT.test(file) || file === path.relative(ROOT, BASELINE_PATH)) continue
    const source = Bun.file(path.join(ROOT, file))
    if (!(await source.exists())) continue
    const text = await source.text()
    for (const pattern of PRIVATE_INFRASTRUCTURE) {
      for (const match of text.matchAll(pattern)) findings.push(`${file}: ${match[0]}`)
    }
  }
  return findings
}

/** How many times each finding appears, so a repeated reference counts once per occurrence. */
function tally(findings: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const finding of findings) counts.set(finding, (counts.get(finding) ?? 0) + 1)
  return counts
}

/** The entries of `findings` that `allowed` doesn't cover, occurrence by occurrence. */
function uncovered(findings: string[], allowed: string[]): string[] {
  const remaining = tally(allowed)
  return findings.filter((finding) => {
    const left = remaining.get(finding) ?? 0
    if (left === 0) return true
    remaining.set(finding, left - 1)
    return false
  })
}

const files = listTrackedFiles()
const current: Baseline = {
  unlicensedFonts: findUnlicensedFonts(files).sort(),
  privateInfrastructure: (await findPrivateInfrastructure(files)).sort(),
}

let baseline = (await Bun.file(BASELINE_PATH).json()) as Baseline

if (process.argv.includes('--update')) {
  const shrunk: Baseline = {
    unlicensedFonts: uncovered(
      baseline.unlicensedFonts,
      uncovered(baseline.unlicensedFonts, current.unlicensedFonts)
    ),
    privateInfrastructure: uncovered(
      baseline.privateInfrastructure,
      uncovered(baseline.privateInfrastructure, current.privateInfrastructure)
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
  for (const finding of uncovered(current[key], baseline[key])) {
    failures.push(`  new ${key}: ${finding}`)
  }
  for (const finding of uncovered(baseline[key], current[key])) {
    failures.push(`  fixed but still in the baseline (${key}): ${finding}`)
  }
}

if (failures.length > 0) {
  console.error(
    `Public-repo audit failed:\n\n${failures.join('\n')}\n\n` +
      '  A font needs its own license beside it, named after its family (geist-LICENSE.txt for Geist-Medium.ttf,\n' +
      '  geist-mono-LICENSE.txt for geist-mono-variable.woff2);\n' +
      '  a font licensed only for use, not redistribution, does not belong in this repository.\n' +
      '  Replace internal hostnames and hosted resource names with placeholders.\n' +
      '  If you removed a finding, run `bun run scripts/check-public-repo.ts --update`.'
  )
  process.exit(1)
}

console.log(
  `Public-repo audit passed (${files.length} files; ${current.unlicensedFonts.length + current.privateInfrastructure.length} baselined).`
)
