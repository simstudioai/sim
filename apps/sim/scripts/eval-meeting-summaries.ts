/**
 * Writes real summaries of fictional meetings and checks what they say. Opt-in: it calls the model
 * with the ANTHROPIC_API_KEY_1 in the environment, and needs nothing else running.
 *
 *   bun scripts/eval-meeting-summaries.ts [part of a fixture's name]
 *
 * Set MEETING_SUMMARY_REPORT_PATH to keep the results as JSON.
 */
import { writeFileSync } from 'node:fs'
import { getErrorMessage } from '@sim/utils/errors'
import { hasRotatingApiKey } from '@/lib/core/config/api-keys'
import { writeSummary } from '@/lib/meetings/summary/write'
import { MEETING_FIXTURES } from '@/scripts/fixtures/meeting-summaries'

if (!hasRotatingApiKey('anthropic')) {
  process.stderr.write('Set ANTHROPIC_API_KEY_1 to run this.\n')
  process.exit(1)
}

const filter = process.argv[2]?.toLowerCase() ?? ''
const fixtures = MEETING_FIXTURES.filter(({ name }) => name.toLowerCase().includes(filter))
if (fixtures.length === 0) {
  process.stderr.write(`No fixture's name has "${filter}" in it.\n`)
  process.exit(1)
}
const report: Record<string, unknown>[] = []

for (const fixture of fixtures) {
  const started = Date.now()
  let cost = 0
  try {
    const { gist, body } = await writeSummary(fixture.input, {
      organizationId: 'eval',
      payer: { billingEntity: { type: 'organization', id: 'eval' }, payerSubscription: null },
      signal: AbortSignal.timeout(240_000),
      onUsage: async (_call, response) => {
        cost += response.cost?.total ?? 0
      },
    })
    const text = `${gist}\n\n${body}`
    const problems = [
      ...fixture.expect
        .filter((pattern) => !pattern.test(text))
        .map((pattern) => `missing ${pattern}`),
      ...(fixture.reject ?? [])
        .filter((pattern) => pattern.test(text))
        .map((pattern) => `has ${pattern}`),
    ]
    report.push({ name: fixture.name, problems, gist, body, cost, ms: Date.now() - started })
    process.stdout.write(
      `\n${problems.length ? 'FAIL' : 'PASS'} ${fixture.name} (${Date.now() - started} ms, $${cost.toFixed(4)})\n${problems.map((problem) => `  ${problem}\n`).join('')}\n${text}\n`
    )
  } catch (error) {
    const problem = getErrorMessage(error)
    report.push({ name: fixture.name, problems: [problem], ms: Date.now() - started })
    process.stdout.write(`\nFAIL ${fixture.name}\n  ${problem}\n`)
  }
}

const { MEETING_SUMMARY_REPORT_PATH: path } = process.env
if (path) writeFileSync(path, JSON.stringify(report, null, 2))
process.exit(
  report.every(({ problems }) => Array.isArray(problems) && problems.length === 0) ? 0 : 1
)
