/**
 * Scaling checks. A case times the same step at `n` and `16n` and bounds the ratio: linear work
 * grows about 16x (n log n about 20x), quadratic work 256x. The time is the CPU time of the test's
 * own thread, not wall clock: on a contended runner a long large-input call spans many scheduler
 * slices and absorbs the whole slowdown while a short small-input call often fits in one, which
 * skews a wall-clock ratio upward no matter how many runs it keeps the best of. The best of several
 * runs absorbs a stray pause or GC.
 */
import { expect } from 'vitest'

/**
 * How many times larger the second input is than the first. A case that sizes `n` from a limit its
 * step enforces divides that limit by this, so `SCALING_FACTOR * n` stays inside it.
 */
export const SCALING_FACTOR = 16

/**
 * Linear growth is 16x and n log n about 20x; quadratic is 256x, four times this bound. With an 8x
 * gap and a 20x bound, linear steps measured 20-25x on CI, so that bound sat inside the noise of
 * correct code; every caller passes under this one.
 */
const MAX_GROWTH = 64

/**
 * A large sample that grew less than this did not do the work: it most likely hit a size limit and
 * returned early (about 1x), which would pass any upper bound while measuring nothing. A cheap step
 * whose fixed cost dominates at `n` still grows a few times over.
 */
const MIN_GROWTH = 2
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
  make(SCALING_FACTOR * n)()
  let small = Number.POSITIVE_INFINITY
  let large = Number.POSITIVE_INFINITY
  for (let i = 0; i < RUNS; i += 1) {
    small = Math.min(small, perRunMs(make(n)))
    large = Math.min(large, perRunMs(make(SCALING_FACTOR * n)))
    if (i > 0 && large / small < MAX_GROWTH) break
  }
  return large / small
}

/**
 * Asserts the step `make(n)` returns grows linearly (or n log n) from `n` to `16n`, failing
 * anything quadratic. `make` builds the input outside the timed step.
 */
export function expectLinearGrowth(make: (n: number) => () => void, n: number): void {
  const ratio = growth(make, n)
  expect(ratio).toBeGreaterThanOrEqual(MIN_GROWTH)
  expect(ratio).toBeLessThan(MAX_GROWTH)
}
