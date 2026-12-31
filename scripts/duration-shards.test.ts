import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'
import { partitionFiles } from '@scripts/duration-shards'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Reporter, startVitest, type Vitest } from 'vitest/node'
import { durationBalancedSequencer, FileDurationReporter } from '../vitest.shared'

describe('duration-balanced file partitions', () => {
  it('keeps whole files and assigns every discovered file exactly once, including unmeasured files', () => {
    const files = ['a.spec.ts', 'b.spec.ts', 'new/nested.test.ts', 'unmeasured.spec.ts']
    const shards = partitionFiles(
      files,
      { 'a.spec.ts': 100, 'b.spec.ts': 1, 'deleted.spec.ts': 999 },
      3
    )
    expect(shards.flat().sort()).toEqual([...files].sort())
    expect(shards.every((shard) => shard.length > 0)).toBe(true)
  })

  it('separates long files instead of packing them into the same shard', () => {
    const weights = { a: 90, b: 20, c: 10, d: 100, e: 80 }
    const shards = partitionFiles(Object.keys(weights), weights, 3)
    const loads = shards.map((files) =>
      files.reduce((sum, file) => sum + weights[file as keyof typeof weights], 0)
    )
    expect(Math.max(...loads)).toBe(100)
  })

  it('gives all runners the same partition regardless of discovery order and equal weights', () => {
    const files = ['z', 'b', 'a', 'nested/c', 'x']
    expect(partitionFiles(files, {}, 3)).toEqual(partitionFiles([...files].reverse(), {}, 3))
  })

  it('preserves zero-duration files without placing every skipped file in one empty shard', () => {
    const shards = partitionFiles(['a', 'b', 'c'], { a: 0, b: 0, c: 0 }, 3)
    expect(shards.map((files) => files.length)).toEqual([1, 1, 1])
  })

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid shard count %s',
    (count) => {
      expect(() => partitionFiles(['a'], {}, count)).toThrow('shard count')
    }
  )
})

describe('partition weight options', () => {
  it('weighs an unmeasured file at unknownSeconds instead of the median when given', () => {
    const shards = partitionFiles(['a', 'b', 'new'], { a: 10, b: 10 }, 2, { unknownSeconds: 20 })
    expect(shards).toEqual([['new'], ['a', 'b']])
  })

  it('keeps sub-second weights proportional when the floor is lowered', () => {
    const shards = partitionFiles(['a', 'b', 'c', 'd'], { a: 0.2, b: 0.2, c: 0.3, d: 0.1 }, 2, {
      minimumSeconds: 0.05,
    })
    expect(shards).toEqual([
      ['c', 'd'],
      ['a', 'b'],
    ])
  })
})

/**
 * Real Vitest runs over a throwaway workspace: discovery, `--shard`, the sequencer, and the
 * duration reporter whose keys the committed weights file must match.
 */
describe('durationBalancedSequencer in a Vitest run', () => {
  const SHARDS = 4
  const MEASURED = Array.from({ length: 4 }, (_, index) => `app/f${index}.test.ts`)
  const NEW_FILE = 'app/new.test.ts'
  const FILES = [...MEASURED, NEW_FILE].sort()
  let root = ''

  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'duration-sequencer-')))
    writeFileSync(path.join(root, 'bun.lock'), '')
    mkdirSync(path.join(root, 'app'))
    for (const file of FILES) {
      writeFileSync(
        path.join(root, file),
        "import { test } from 'vitest'\ntest('runs', () => {})\n"
      )
    }
    const weights: Record<string, number> = { 'app/deleted.test.ts': 500, [MEASURED[0]]: 30 }
    for (const file of MEASURED.slice(1)) weights[file] = 1
    writeFileSync(path.join(root, 'weights.json'), JSON.stringify(weights))
  })

  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  /**
   * Runs the workspace once and returns what Vitest printed during the run. `inspect` gets the
   * Vitest instance after the run and before it closes.
   */
  async function run(options: {
    shard?: string
    seed?: number
    reporter: Reporter
    inspect?: (vitest: Vitest) => Promise<void>
  }) {
    let output = ''
    const stdout = new Writable({
      write(chunk, _encoding, done) {
        output += String(chunk)
        done()
      },
    })
    const vitest = await startVitest(
      'test',
      [],
      {
        root,
        config: false,
        watch: false,
        shard: options.shard,
        reporters: [options.reporter],
        maxWorkers: 1,
        fileParallelism: false,
        sequence: {
          seed: options.seed,
          sequencer: durationBalancedSequencer({
            durationsFile: 'weights.json',
            refreshScript: 'scripts/update-unit-durations.ts',
            shuffle: true,
            leadSeconds: 10,
            minimumSeconds: 0.05,
          }),
        },
      },
      undefined,
      { stdout }
    )
    const printed = output
    try {
      await options.inspect?.(vitest)
    } finally {
      await vitest.close()
    }
    return printed
  }

  it('runs every file in exactly one shard, new files included, and isolates the heavy file', async () => {
    const report = path.join(root, 'durations-1.json')
    const shards: string[][] = []
    await run({
      shard: `1/${SHARDS}`,
      reporter: new FileDurationReporter(report),
      inspect: async (vitest) => {
        const specs = await vitest.globTestSpecifications()
        const sequencer = new vitest.config.sequence.sequencer(vitest)
        for (let index = 1; index <= SHARDS; index++) {
          vitest.config.shard = { index, count: SHARDS }
          const selected = await sequencer.shard(specs)
          shards.push(selected.map((spec) => path.relative(root, spec.moduleId)).sort())
        }
      },
    })
    expect(Object.keys(JSON.parse(readFileSync(report, 'utf8'))).sort()).toEqual(shards[0])
    expect(shards.flat().sort()).toEqual(FILES)
    expect(new Set(shards.flat()).size).toBe(FILES.length)
    expect(shards).toContainEqual([MEASURED[0]])
  })

  it('starts the heavy file first, then shuffles the rest by seed and replays a seed', async () => {
    const relative = (files: string[]) => files.map((file) => path.relative(root, file))
    const started: string[] = []
    const sorted: string[][] = []
    const output = await run({
      seed: 1,
      reporter: {
        onTestModuleStart: (module) => {
          started.push(module.moduleId)
        },
      },
      inspect: async (vitest) => {
        const specs = await vitest.globTestSpecifications()
        const sequencer = new vitest.config.sequence.sequencer(vitest)
        for (const seed of [1, 2, 1]) {
          vitest.config.sequence.seed = seed
          const order = await sequencer.sort(specs)
          sorted.push(relative(order.map((spec) => spec.moduleId)))
        }
      },
    })
    expect(output).toContain('seed "1"')
    const [first, second, replay] = sorted
    expect(relative(started)).toEqual(first)
    expect([...first].sort()).toEqual(FILES)
    expect(first[0]).toBe(MEASURED[0])
    expect(second[0]).toBe(MEASURED[0])
    expect(second).not.toEqual(first)
    expect(replay).toEqual(first)
  })
})
