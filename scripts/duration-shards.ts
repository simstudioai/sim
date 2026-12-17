import { writeFile } from 'node:fs/promises'
import { compareStrings } from '@sim/utils/string'

export interface FileWeightOptions {
  /** Seconds a file without a measured duration is assumed to take. Defaults to the median measured file. */
  unknownSeconds?: number
  /** Floor for a measured file, so one that skips every test still pays its import. Defaults to 1. */
  minimumSeconds?: number
}

/**
 * Each file's scheduling weight in seconds: its measured duration raised to the floor, or the
 * fallback for a file with no usable measurement (new, renamed, or never recorded).
 */
export function weighFiles(
  files: readonly string[],
  durations: Record<string, unknown>,
  { unknownSeconds, minimumSeconds = 1 }: FileWeightOptions = {}
): Map<string, number> {
  const recorded = (file: string) => {
    const value = durations[file]
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
  }
  const measured = files
    .map(recorded)
    .filter((duration): duration is number => duration !== undefined && duration > 0)
    .sort((a, b) => a - b)
  const fallback = unknownSeconds ?? measured[Math.floor(measured.length / 2)] ?? minimumSeconds
  return new Map(
    files.map((file) => {
      const value = recorded(file)
      return [file, value === undefined ? fallback : Math.max(minimumSeconds, value)]
    })
  )
}

/**
 * Partitions discovered files without splitting their serial fixtures or omitting unmeasured files.
 * Files go longest first, ties by path, to the currently lightest shard (the lowest index on a
 * tie), so every runner computes the same partition from the same file list and weights.
 */
export function partitionFiles(
  files: readonly string[],
  durations: Record<string, unknown>,
  count: number,
  options: FileWeightOptions = {}
): string[][] {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('Invalid shard count')
  const weights = weighFiles(files, durations, options)
  const weight = (file: string) => weights.get(file) ?? 0
  const shards = Array.from({ length: count }, () => ({ files: [] as string[], seconds: 0 }))
  for (const file of [...files].sort((a, b) => weight(b) - weight(a) || compareStrings(a, b))) {
    const target = shards.reduce((smallest, shard) =>
      shard.seconds < smallest.seconds ? shard : smallest
    )
    target.files.push(file)
    target.seconds += weight(file)
  }
  return shards.map((shard) => shard.files.sort(compareStrings))
}

/**
 * Writes each file's mean sampled seconds, sorted by path and rounded to `decimals`, as the
 * committed weights file `output`.
 */
export async function writeMeanDurations(
  output: string,
  samples: ReadonlyMap<string, readonly number[]>,
  decimals: number
): Promise<void> {
  const scale = 10 ** decimals
  const durations = Object.fromEntries(
    [...samples.keys()].sort(compareStrings).map((file) => {
      const values = samples.get(file) ?? []
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length
      return [file, Math.round(mean * scale) / scale]
    })
  )
  await writeFile(output, `${JSON.stringify(durations, null, 2)}\n`)
}
