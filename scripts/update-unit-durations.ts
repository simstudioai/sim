#!/usr/bin/env bun
/**
 * Rewrites `apps/sim/vitest.unit-durations.json`, the per-file weights the app's unit-test shards
 * are balanced by (`durationBalancedSequencer` in `vitest.shared.ts`), from CI runs' unit reports.
 *
 *   gh run download <run-id> -p 'unit-durations-*' -D /tmp/unit-durations
 *   bun run scripts/update-unit-durations.ts /tmp/unit-durations [more run dirs…]
 *
 * Each app test shard writes `unit-durations.json` (`FileDurationReporter`): a file's whole cost in
 * its worker, from environment setup through its last test, measured under the same load every
 * shard runs with. A file's weight is its mean across every report given, so pass several runs to
 * smooth runner noise. Weights only steer balance; a stale file never changes what runs.
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { writeMeanDurations } from '@scripts/duration-shards'
import { createLogger } from '@sim/logger'

const logger = createLogger('UpdateUnitDurations')
const REPORT_NAME = 'unit-durations.json'
const ROOT = path.resolve(import.meta.dir, '..')
const OUTPUT = path.join(ROOT, 'apps/sim/vitest.unit-durations.json')

const sources = process.argv.slice(2)
if (sources.length === 0) {
  logger.error('Usage: bun run scripts/update-unit-durations.ts <downloaded-reports-dir>...')
  process.exit(1)
}

const samples = new Map<string, number[]>()
let reports = 0
for (const source of sources) {
  const entries = await readdir(path.resolve(source), { withFileTypes: true, recursive: true })
  const found = entries.filter((entry) => entry.isFile() && entry.name === REPORT_NAME)
  // A Turbo cache hit or a failed shard uploads no report, and its files fall back to the median.
  logger.info(`${found.length} reports under ${source}`)
  for (const entry of found) {
    reports++
    const report = JSON.parse(await readFile(path.join(entry.parentPath, entry.name), 'utf8'))
    for (const [file, seconds] of Object.entries(report as Record<string, unknown>)) {
      if (typeof seconds !== 'number' || !Number.isFinite(seconds)) continue
      samples.set(file, [...(samples.get(file) ?? []), seconds])
    }
  }
}

if (samples.size === 0) {
  logger.error(`No ${REPORT_NAME} reports with file durations under ${sources.join(', ')}`)
  process.exit(1)
}

await writeMeanDurations(OUTPUT, samples, 2)
logger.info(`Wrote ${samples.size} file weights from ${reports} reports to ${OUTPUT}`)
