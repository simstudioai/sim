/**
 * Names the voices of meeting transcripts with the pass a summary runs first, and scores the names
 * against the ones each transcript says are right. Opt-in: it calls an Anthropic model, the
 * deployment's default unless MEETING_SPEAKER_NAMES_MODEL names another, with the
 * ANTHROPIC_API_KEY_1 in the environment, and needs nothing else running: no database, no saved
 * keys. Transcripts stay outside the repository, since real ones belong to the people in them. A
 * meeting whose naming pass fails says so in the report; the warning logged above it says why.
 *
 *   MEETING_SPEAKER_NAMES_DATA=/path/to/transcripts \
 *   MEETING_SPEAKER_NAMES_REPORT_PATH=/path/to/report.json \
 *     bun scripts/eval-meeting-speaker-names.ts
 *
 * Each `*.json` file in the directory is one meeting, as {@link meetingSchema} describes it. A name
 * given to a voice that `expected` names otherwise, or not at all, is wrong, and any wrong name
 * fails the run: a voice left as "Speaker 2" costs far less than one called by the wrong name.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { getErrorMessage } from '@sim/utils/errors'
import { z } from 'zod'
import type { SummaryInput } from '@/lib/meetings/summary/prompt'
import type { SummaryModel } from '@/lib/meetings/summary/write'

const { MEETING_SPEAKER_NAMES_DATA: dataDir, MEETING_SPEAKER_NAMES_REPORT_PATH: reportPath } =
  process.env
if (!dataDir || !reportPath) {
  process.stderr.write(
    'Set MEETING_SPEAKER_NAMES_DATA to a directory of transcripts and MEETING_SPEAKER_NAMES_REPORT_PATH to where the report goes.\n'
  )
  process.exit(1)
}

// The model code imports the database client, which refuses to load without an address. The eval
// never queries it, so without one it gets an address nothing listens on, before anything loads.
process.env.DATABASE_URL ??= 'postgresql://eval@127.0.0.1:1/eval'
const { getRotatingApiKey, hasRotatingApiKey } = await import('@/lib/core/config/api-keys')
const { hasUnnamedVoice } = await import('@/lib/meetings/summary/names')
const { proveSpeakerNames } = await import('@/lib/meetings/summary/write')
const { nameWords } = await import('@/lib/meetings/voice-names')
const { resolveDeploymentDefaultModel } = await import('@/providers/deployment-default-model')
const { getMaxOutputTokensForModel } = await import('@/providers/models')
const { getProviderFromModel } = await import('@/providers/utils')

const meetingSchema = z.object({
  ownerName: z.string(),
  attendees: z.array(z.object({ name: z.string().nullable(), email: z.string() })).default([]),
  /** Names the owner or the meeting app gave voices, by label. */
  givenNames: z.array(z.object({ label: z.string(), name: z.string() })).default([]),
  lines: z.array(
    z.object({
      seq: z.number(),
      kind: z.enum(['speech', 'gap']).default('speech'),
      track: z.enum(['me', 'others']),
      speakerLabel: z.string().nullable().default(null),
      text: z.string(),
      startMs: z.number(),
      endMs: z.number(),
    })
  ),
  /** Each voice's right name, by label, or null for one the transcript does not name. */
  expected: z.record(z.string(), z.string().nullable()),
})

if (!hasRotatingApiKey('anthropic')) {
  process.stderr.write('Set ANTHROPIC_API_KEY_1 to run this.\n')
  process.exit(1)
}
const model = process.env.MEETING_SPEAKER_NAMES_MODEL || resolveDeploymentDefaultModel()
if (getProviderFromModel(model) !== 'anthropic') {
  process.stderr.write(`${model} is not an Anthropic model; set MEETING_SPEAKER_NAMES_MODEL.\n`)
  process.exit(1)
}
const target: SummaryModel = {
  model,
  provider: 'anthropic',
  apiKey: getRotatingApiKey('anthropic'),
  isBYOK: false,
  maxTokens: Math.min(20_000, getMaxOutputTokensForModel(model)),
}

/**
 * The same name, word for word, or one side is a single word of the other: "Theo" is "Theo
 * Marchetti", but "Theo Lindqvist" is not.
 */
function isSamePerson(named: string, expected: string): boolean {
  const [a, b] = [nameWords(named), nameWords(expected)]
  if (a.length === b.length) return a.every((word, i) => word === b[i])
  return (a.length === 1 && b.includes(a[0])) || (b.length === 1 && a.includes(b[0]))
}

const files = readdirSync(dataDir)
  .filter((file) => file.endsWith('.json'))
  .sort()
// The report is never written among the transcripts, where it could replace one or be read as one,
// however a link points there.
const reportFile = existsSync(reportPath)
  ? realpathSync(reportPath)
  : join(realpathSync(dirname(resolve(reportPath))), basename(reportPath))
if (dirname(reportFile) === realpathSync(dataDir)) {
  process.stderr.write('Write the report outside MEETING_SPEAKER_NAMES_DATA.\n')
  process.exit(1)
}
const report: Record<string, unknown>[] = []
const totals = { correct: 0, wrong: 0, missed: 0, failed: 0 }

for (const file of files) {
  const started = Date.now()
  let cost = 0
  try {
    const meeting = meetingSchema.parse(JSON.parse(readFileSync(join(dataDir, file), 'utf8')))
    const input: SummaryInput = {
      title: 'Meeting',
      startedAt: new Date(),
      timeZone: 'UTC',
      ownerName: meeting.ownerName,
      description: null,
      attendees: meeting.attendees,
      ownAddress: null,
      notes: null,
      lines: meeting.lines.map((line) => ({ ...line, speakerName: null })),
      givenNames: meeting.givenNames,
      transcriptFullAtMs: null,
      url: 'https://sim.example/meetings/eval',
    }
    // Every voice named already leaves nothing to ask the model, and nothing to score.
    const names = hasUnnamedVoice(input.lines, input.givenNames)
      ? await proveSpeakerNames(input, {
          target,
          signal: AbortSignal.timeout(240_000),
          onUsage: async (_call, response) => {
            cost += response.cost?.total ?? 0
          },
        })
      : []
    if (names === null) throw new Error('The naming pass failed')
    const scored = names.map(({ label, name }) => {
      const expected = meeting.expected[label] ?? null
      return { label, name, expected, right: expected !== null && isSamePerson(name, expected) }
    })
    const named = new Set([...names, ...meeting.givenNames].map(({ label }) => label))
    const missed = Object.entries(meeting.expected).flatMap(([label, expected]) =>
      expected !== null && !named.has(label) ? [{ label, expected }] : []
    )
    const correct = scored.filter(({ right }) => right).length
    const wrong = scored.length - correct
    totals.correct += correct
    totals.wrong += wrong
    totals.missed += missed.length
    report.push({ file, correct, wrong, names: scored, missed, cost, ms: Date.now() - started })
    process.stdout.write(
      `${wrong ? 'FAIL' : 'PASS'} ${file}: ${correct} right, ${wrong} wrong, ${missed.length} missed ($${cost.toFixed(4)})\n`
    )
  } catch (error) {
    totals.failed += 1
    report.push({ file, error: getErrorMessage(error), cost, ms: Date.now() - started })
    process.stdout.write(`FAIL ${file}: ${getErrorMessage(error)}\n`)
  }
}

writeFileSync(reportPath, JSON.stringify({ totals, meetings: report }, null, 2))
process.stdout.write(
  `\n${files.length} meetings: ${totals.correct} right, ${totals.wrong} wrong, ${totals.missed} missed, ${totals.failed} failed\n`
)
process.exit(totals.wrong === 0 && totals.failed === 0 && files.length > 0 ? 0 : 1)
