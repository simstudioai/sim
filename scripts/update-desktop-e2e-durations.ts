#!/usr/bin/env bun
/**
 * Rewrites `apps/desktop/e2e-durations.json`, the per-file weights `scripts/desktop-e2e.ts` splits
 * the desktop e2e shards by, from the `desktop-smoke-reports-*` artifacts of one or more CI runs.
 *
 *   gh run download <run-id> -p 'desktop-smoke-reports-*' -D /tmp/desktop-reports/<run-id>
 *   bun run scripts/update-desktop-e2e-durations.ts /tmp/desktop-reports [more dirs...]
 *
 * Shards run one worker each, so a file's weight is the sum of its tests' durations in one
 * report, averaged across every report it appears in. Weights only steer balance; a stale file
 * never changes what runs.
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { writeMeanDurations } from '@scripts/duration-shards'
import { createLogger } from '@sim/logger'

interface PlaywrightSuite {
  file: string
  specs?: { tests: { results: { duration: number }[] }[] }[]
  suites?: PlaywrightSuite[]
}

const logger = createLogger('UpdateDesktopE2EDurations')
const REPORT_NAME = 'desktop-smoke.json'
const OUTPUT = path.resolve(import.meta.dir, '../apps/desktop/e2e-durations.json')

/** Milliseconds every test in `suite` and its nested suites took. */
function suiteMilliseconds(suite: PlaywrightSuite): number {
  const own = (suite.specs ?? [])
    .flatMap((spec) => spec.tests)
    .flatMap((test) => test.results)
    .reduce((sum, result) => sum + result.duration, 0)
  return (suite.suites ?? []).reduce((sum, child) => sum + suiteMilliseconds(child), own)
}

const sources = process.argv.slice(2)
if (sources.length === 0) {
  logger.error('Usage: bun run scripts/update-desktop-e2e-durations.ts <downloaded-reports-dir>...')
  process.exit(1)
}

const reports: string[] = []
for (const source of sources) {
  const entries = await readdir(path.resolve(source), { withFileTypes: true, recursive: true })
  for (const entry of entries) {
    if (entry.isFile() && entry.name === REPORT_NAME) {
      reports.push(path.join(entry.parentPath, entry.name))
    }
  }
}
const samples = new Map<string, number[]>()
for (const reportPath of reports) {
  const report = JSON.parse(await readFile(reportPath, 'utf8')) as { suites: PlaywrightSuite[] }
  for (const suite of report.suites) {
    samples.set(suite.file, [...(samples.get(suite.file) ?? []), suiteMilliseconds(suite) / 1000])
  }
}

if (samples.size === 0) {
  logger.error(`No ${REPORT_NAME} reports under ${sources.join(', ')}`)
  process.exit(1)
}

await writeMeanDurations(OUTPUT, samples, 2)
logger.info(`Wrote ${samples.size} file weights from ${reports.length} reports to ${OUTPUT}`)
