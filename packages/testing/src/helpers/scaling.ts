/**
 * Scaling checks. A case times the same step at `n` and `16n` and bounds the ratio: linear work
 * grows about 16x (n log n about 20x), quadratic work 256x. The time is the CPU time of the test's
 * own thread, not wall clock: on a contended runner a long large-input call spans many scheduler
 * slices and absorbs the whole slowdown while a short small-input call often fits in one, which
 * skews a wall-clock ratio upward no matter how many runs it keeps the best of. The best of several
 * runs absorbs a stray pause or GC.
 */
import { expect } from 'vitest'

/** How many times larger the second input is than the first. */
const SCALE = 16

/**
 * Linear growth is 16x and n log n about 20x; 64x leaves 3-4x room for allocation, cache and GC
 * noise on a slow runner and still fails anything quadratic (256x) by a factor of four. At 8x/20x a
 * linear step measured 25x on CI, so the old margin failed linear code.
 */
const MAX_GROWTH = 64
const RUNS = 5

/** Repeats `run` for at least `MIN_SAMPLE_MS` of CPU time, so a coarse clock still times a fast step. */
const MIN_SAMPLE_MS = 100
/** Wall-clock cap on one sample, so a starved runner takes fewer calls instead of hitting a timeout. */
const MAX_SAMPLE_WALL_MS = 1_000

/**
 * `process.threadCpuUsage` (Node 22.19+, which CI runs), read through `globalThis` because this
 * helper also compiles in packages without Node types. Elsewhere the clock is wall time.
 */
const nodeProcess = (
  globalThis as { process?: { threadCpuUsage?: () => { user: number; system: number } } }
).process

/** Milliseconds of CPU this thread has used, or wall time where the runtime does not report it. */
function now(): number {
  const usage = nodeProcess?.threadCpuUsage?.()
  return usage ? (usage.user + usage.system) / 1_000 : Date.now()
}

function perRunMs(run: () => void): number {
  const wallStart = Date.now()
  const start = now()
  let runs = 0
  let elapsed = 0
  do {
    run()
    runs += 1
    elapsed = now() - start
  } while (elapsed < MIN_SAMPLE_MS && Date.now() - wallStart < MAX_SAMPLE_WALL_MS)
  return elapsed / runs
}

/**
 * How much slower the step runs at `16n` than at `n`. `make(n)` builds the input untimed and
 * returns the step. Small and large runs alternate, so a burst of machine load slows both sides
 * of the ratio instead of one; each side keeps its best run. A linear step stops as soon as its
 * ratio is under `MAX_GROWTH`, and a quadratic one never gets there.
 */
function growth(make: (n: number) => () => void, n: number): number {
  make(n)()
  make(SCALE * n)()
  let small = Number.POSITIVE_INFINITY
  let large = Number.POSITIVE_INFINITY
  for (let i = 0; i < RUNS; i += 1) {
    small = Math.min(small, perRunMs(make(n)))
    large = Math.min(large, perRunMs(make(SCALE * n)))
    if (i > 0 && large / small < MAX_GROWTH) break
  }
  return large / small
}

/**
 * Asserts the step `make(n)` returns grows linearly (or n log n) from `n` to `16n`, failing
 * anything quadratic. `make` builds the input outside the timed step.
 */
export function expectLinearGrowth(make: (n: number) => () => void, n: number): void {
  expect(growth(make, n)).toBeLessThan(MAX_GROWTH)
}
