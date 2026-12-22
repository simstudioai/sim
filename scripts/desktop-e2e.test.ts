import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { selectDesktopShard } from '@scripts/desktop-e2e'
import { expect, it } from 'vitest'

/**
 * `playwright test --list --reporter=json` over the fixture below, trimmed to the fields the script
 * reads plus each spec's file: the factory's test is declared in a helper, but its outer suite owns
 * the discoverable file.
 */
const LISTED = {
  config: { rootDir: '/fixture/tests' },
  suites: [
    {
      file: 'brand-new.test.ts',
      specs: [{ title: 'brand-new.test.ts', file: 'brand-new.test.ts' }],
    },
    { file: 'nested/a[1].spec.ts', specs: [{ title: 'factory', file: 'support/factory.ts' }] },
    { file: 'ordinary.spec.ts', specs: [{ title: 'ordinary.spec.ts', file: 'ordinary.spec.ts' }] },
  ],
  errors: [],
}

it.each([
  { index: 1, file: 'brand-new.test.ts' },
  { index: 2, file: 'nested/a[1].spec.ts' },
  { index: 3, file: 'ordinary.spec.ts' },
])('selects only $file for desktop shard $index/3', ({ index, file }) => {
  expect(selectDesktopShard(LISTED, {}, index, 3).selected).toEqual([file])
})

it('executes only the selected factory-declared test on desktop shard 2/3', () => {
  const root = resolve(import.meta.dirname, '..')
  const fixture = mkdtempSync(join(tmpdir(), 'desktop-shard-'))
  try {
    symlinkSync(join(root, 'node_modules'), join(fixture, 'node_modules'), 'dir')
    writeFileSync(join(fixture, 'package.json'), '{"type":"module"}')
    writeFileSync(
      join(fixture, 'playwright.config.ts'),
      "export default { testDir: './tests', workers: 1, retries: 0 }"
    )
    mkdirSync(join(fixture, 'tests/nested'), { recursive: true })
    mkdirSync(join(fixture, 'tests/support'), { recursive: true })
    writeFileSync(
      join(fixture, 'tests/support/factory.ts'),
      "import { test } from '@playwright/test'; export function register() { test('factory', () => {}); }"
    )
    writeFileSync(
      join(fixture, 'tests/nested/a[1].spec.ts'),
      "import { register } from '../support/factory'; register();"
    )
    for (const file of ['brand-new.test.ts', 'ordinary.spec.ts']) {
      writeFileSync(
        join(fixture, 'tests', file),
        `import { test } from '@playwright/test'; test('${file}', () => {});`
      )
    }
    const cases: { title: string; status: string }[] = []
    const reportPath = join(fixture, 'report.json')
    const result = spawnSync('bun', ['run', join(root, 'scripts/desktop-e2e.ts'), '2/3'], {
      cwd: fixture,
      env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath },
      encoding: 'utf8',
      timeout: 10_000,
    })
    expect(result.status, result.stdout + result.stderr).toBe(0)
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
      suites: { specs: { title: string; tests: { results: { status: string }[] }[] }[] }[]
    }
    for (const suite of report.suites) {
      for (const spec of suite.specs) {
        for (const test of spec.tests) {
          for (const run of test.results) cases.push({ title: spec.title, status: run.status })
        }
      }
    }
    expect(cases).toEqual([{ title: 'factory', status: 'passed' }])
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})
