import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { type BrowserContext, chromium, expect, type Page } from '@playwright/test'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { makeSignature } from 'better-auth/crypto'
import postgres from 'postgres'

/**
 * Writing notes and editing the summary in a browser, against a running Sim with Meetings on and a
 * running realtime server. The database must be disposable: SQL seeds it and reads what was saved,
 * and nothing is removed afterwards. No model is ever asked anything.
 *
 * Run with `bun --no-env-file scripts/test-meeting-notes-e2e.ts` from apps/sim. The report, with
 * screenshots beside it, goes to `MEETING_NOTES_E2E_REPORT_PATH`.
 */
const logger = createLogger('MeetingNotesE2E')

function required(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(required('MEETING_NOTES_E2E_BASE_URL'))
assert(['localhost', '127.0.0.1'].includes(baseUrl.hostname), 'The app must be on a loopback host')
const authSecret = required('MEETING_NOTES_E2E_AUTH_SECRET')
const reportPath = required('MEETING_NOTES_E2E_REPORT_PATH')
const sql = postgres(
  assertDisposableTestDatabaseUrl(required('MEETING_NOTES_E2E_DATABASE_URL')).toString(),
  { max: 2 }
)

/** Longer than the relay waits before it saves, and than a first compile under `next dev`. */
const SAVE_TIMEOUT_MS = 40_000
const COMPILE_TIMEOUT_MS = 240_000
const checks: { name: string; status: string; durationMs: number; error?: string }[] = []

async function check(name: string, run: () => Promise<void>) {
  const started = performance.now()
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: performance.now() - started })
    logger.info('Passed', { name })
  } catch (error) {
    const message = getErrorMessage(error)
    checks.push({ name, status: 'failed', durationMs: performance.now() - started, error: message })
    logger.error('Failed', { name, error: message })
  }
}

async function person(organizationId: string, name: string, role: 'owner' | 'member') {
  const id = generateId()
  const email = `${id}@meeting-notes-e2e.test`
  await sql`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
    values (${id}, ${name}, ${email}, ${email}, true, now(), now())`
  await sql`insert into user_stats (id, user_id) values (${generateId()}, ${id})`
  await sql`insert into member (id, user_id, organization_id, role)
    values (${generateId()}, ${id}, ${organizationId}, ${role})`
  const token = generateShortId()
  await sql`insert into session (id, token, user_id, expires_at, created_at, updated_at)
    values (${generateId()}, ${token}, ${id}, now() + interval '1 day', now(), now())`
  return { id, cookie: `${token}.${await makeSignature(token, authSecret)}` }
}

const browser = await chromium.launch()
async function signIn({ cookie }: { cookie: string }, colorScheme: 'light' | 'dark' = 'light') {
  const context = await browser.newContext({ colorScheme, viewport: { width: 1280, height: 800 } })
  await context.addCookies([
    {
      name: 'better-auth.session_token',
      value: encodeURIComponent(cookie),
      url: baseUrl.origin,
      httpOnly: true,
    },
  ])
  return context
}

const screenshot = (page: Page, name: string) =>
  page.screenshot({ path: join(dirname(reportPath), `${name}.png`) })
const document = (page: Page, name: 'My notes' | 'Summary') =>
  page.locator(`[role="textbox"][aria-label="${name}"][aria-readonly="false"]`)
/** Puts the cursor at the end of a line, as someone reading it would: clicking, then typing. */
const writeAfter = async (page: Page, part: 'My notes' | 'Summary', line: string) => {
  await document(page, part).getByText(line).click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
  await page.waitForTimeout(200)
}
const open = async (context: BrowserContext, path: string) => {
  const page = await context.newPage()
  await page.goto(new URL(path, baseUrl).href, { timeout: COMPILE_TIMEOUT_MS })
  return page
}

await mkdir(dirname(reportPath), { recursive: true })
const organizationId = generateId()
await sql`insert into organization (id, name, slug, created_at)
  values (${organizationId}, 'Meeting notes E2E', ${organizationId}, now())`
const owner = await person(organizationId, 'Ada Owner', 'owner')
const colleague = await person(organizationId, 'Grace Reader', 'member')
const meetingId = generateId()
const path = `/o/${organizationId}/meetings/${meetingId}`
await sql`insert into meeting (id, owner_user_id, organization_id, title, status, started_at, ended_at,
    time_zone, recorder_device_id, stt_model, last_heartbeat_at)
  values (${meetingId}, ${owner.id}, ${organizationId}, 'Launch review', 'ready',
    now() - interval '1 hour', now() - interval '30 minutes', 'UTC', ${generateId()}, 'test', now())`
for (let seq = 0; seq < 30; seq++)
  await sql`insert into meeting_segment (meeting_id, seq, capture, kind, track, text, start_ms, end_ms)
    values (${meetingId}, ${seq}, 1, 'speech', 'me', ${`Line ${seq} of what was said`},
      ${seq * 5_000}, ${seq * 5_000 + 4_000})`
const body = `### Budget

- Q&A moves to *May*
  - Two weeks later than planned

### Next steps

- Ann: Send the draft [0:15](${baseUrl.origin}${path}?line=3)
- Book a room (from notes)`
await sql`insert into meeting_summary (meeting_id, gist, body, model, generated_at)
  values (${meetingId}, 'The team agreed on R&D’s launch date.', ${body}, 'test', now())`
await sql`insert into meeting_share (meeting_id, user_id) values (${meetingId}, ${colleague.id})`

const summary = async () =>
  (
    await sql`select gist, body, version, edited_by_owner_at from meeting_summary
    where meeting_id = ${meetingId}`
  )[0]
const notes = async () =>
  (await sql`select content, version from meeting_note where meeting_id = ${meetingId}`)[0]
const savedNotes = () =>
  expect.poll(async () => (await notes())?.content ?? '', { timeout: SAVE_TIMEOUT_MS })

const context = await signIn(owner)
/** Set to lose everything between the page and the realtime server, with neither being told. */
let isCut = false
await context.routeWebSocket(/socket\.io/, (socket) => {
  const server = socket.connectToServer()
  socket.onMessage((message) => {
    if (!isCut) server.send(message)
  })
  server.onMessage((message) => {
    if (!isCut) socket.send(message)
  })
})
let page = await open(context, path)

await check('opening and leaving the summary does not edit it', async () => {
  const before = await summary()
  await expect(document(page, 'Summary')).toBeVisible({ timeout: COMPILE_TIMEOUT_MS })
  await expect(document(page, 'Summary')).toContainText('The team agreed on R&D’s launch date.')
  await screenshot(page, 'summary-owner-light')
  await page.goto(new URL(`/o/${organizationId}/meetings`, baseUrl).href)
  await page.waitForTimeout(8_000)
  expect(await summary()).toEqual(before)
  page = await open(context, path)
})

await check('a transcript link opens its line beside the summary', async () => {
  await document(page, 'Summary').getByText('0:15').click()
  await expect(page).toHaveURL(/line=3/)
  await expect(page.getByRole('complementary', { name: 'Transcript' })).toBeVisible()
  await screenshot(page, 'summary-with-transcript')
  await page.getByRole('button', { name: 'Transcript', exact: true }).first().click()
})

await check('an edit of the summary is saved, with its links, and counts as one', async () => {
  await writeAfter(page, 'Summary', 'Book a room')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Invite legal')
  await expect
    .poll(async () => (await summary()).body, { timeout: SAVE_TIMEOUT_MS })
    .toContain('- Book a room (from notes)\n- Invite legal')
  const after = await summary()
  expect(after.gist).toBe('The team agreed on R&D’s launch date.')
  expect(after.body).toContain(`[0:15](${baseUrl.origin}${path}?line=3)`)
  expect(after.version).toBeGreaterThan(1)
  expect(after.edited_by_owner_at).not.toBeNull()
})

await check('notes are written on their own tab, which the address keeps', async () => {
  await page.getByText('My notes', { exact: true }).click()
  await expect(page).toHaveURL(/tab=notes/)
  await expect(document(page, 'My notes')).toBeVisible()
  await screenshot(page, 'notes-empty-light')
  expect(await notes()).toBeUndefined()
  await document(page, 'My notes').click()
  await page.keyboard.type('Ask about the halyard budget')
  await savedNotes().toBe('Ask about the halyard budget')
  await page.reload()
  await expect(document(page, 'My notes')).toContainText('Ask about the halyard budget')
})

await check('what was typed and never sent is kept when the page is closed on it', async () => {
  await writeAfter(page, 'My notes', 'halyard')
  isCut = true
  await page.keyboard.type(' and the mast')
  await expect(document(page, 'My notes')).toContainText('and the mast')
  await page.waitForTimeout(500)
  await page.close()
  await sleep(8_000)
  expect((await notes())?.content).toBe('Ask about the halyard budget')
  isCut = false
  page = await open(context, `${path}?tab=notes`)
  await expect(document(page, 'My notes')).toContainText('and the mast')
  await savedNotes().toBe('Ask about the halyard budget and the mast')
})

await check('writing goes on through a lost connection, and is saved on its return', async () => {
  await writeAfter(page, 'My notes', 'halyard')
  await context.setOffline(true)
  await expect(page.getByText('Your changes are kept and will be saved.')).toBeVisible()
  await page.keyboard.type(' and sails')
  await screenshot(page, 'notes-offline')
  await context.setOffline(false)
  await savedNotes().toBe('Ask about the halyard budget and the mast and sails')
})

await check(
  'someone it is shared with reads the summary and sees nothing of the notes',
  async () => {
    const reader = await signIn(colleague)
    const shared = await open(reader, `${path}?tab=notes`)
    const scripts: string[] = []
    shared.on('request', (request) => scripts.push(request.url()))
    await expect(shared.getByText('Invite legal')).toBeVisible({ timeout: COMPILE_TIMEOUT_MS })
    await expect(shared.getByText('My notes')).toHaveCount(0)
    await expect(shared.locator('[contenteditable="true"]')).toHaveCount(0)
    expect(await shared.content()).not.toContain('halyard')
    expect(scripts.filter((url) => url.includes('live-markdown-document'))).toEqual([])
    await screenshot(shared, 'summary-shared')
    await reader.close()
  }
)

await check('it reads well in the dark', async () => {
  const dark = await signIn(owner, 'dark')
  const night = await open(dark, path)
  await night.evaluate(() => localStorage.setItem('sim-theme', 'dark'))
  await night.reload()
  await expect(document(night, 'Summary')).toBeVisible({ timeout: COMPILE_TIMEOUT_MS })
  await screenshot(night, 'summary-owner-dark')
  await dark.close()
})

await check(
  'the recording window is for the notes, with the transcript over or beside them',
  async () => {
    await sql`update meeting set status = 'recording', ended_at = null where id = ${meetingId}`
    const recording = await signIn(owner)
    await recording.addInitScript(
      ({ meetingId, organizationId }) => {
        const state = {
          organizationId,
          meetingId,
          title: 'Launch review',
          phase: 'recording',
          startedAt: new Date().toISOString(),
          elapsedMs: 0,
          capture: 1,
          tracks: { me: 'live', others: 'live' },
          connection: 'online',
          unsentLines: 0,
          notice: null,
          prompt: null,
          resumableUntil: null,
        }
        const silent = () => () => {}
        const meetings = {
          getRecording: async () => state,
          onRecording: silent,
          onTranscript: silent,
          flush: async () => {},
        }
        Object.assign(window, {
          simMeetingWindow: {
            meetings,
            isDocked: async () => false,
            minimize() {},
            setDocked() {},
            answerArrived() {},
          },
        })
      },
      { meetingId, organizationId }
    )
    const floating = await open(recording, `${path}/live`)
    await floating.setViewportSize({ width: 400, height: 620 })
    await expect(document(floating, 'My notes')).toBeVisible({ timeout: COMPILE_TIMEOUT_MS })
    await screenshot(floating, 'window-notes')
    await document(floating, 'My notes').click()
    await floating.keyboard.press('End')
    await floating.keyboard.type('!')
    await floating.getByRole('button', { name: 'Transcript' }).click()
    await expect(floating.getByText('Line 29 of what was said')).toBeVisible()
    await expect(document(floating, 'My notes')).toBeHidden()
    await screenshot(floating, 'window-transcript')
    await floating.setViewportSize({ width: 1100, height: 620 })
    await expect(document(floating, 'My notes')).toBeVisible()
    await screenshot(floating, 'window-wide')
    await savedNotes().toContain('sails!')
    await recording.close()
  }
)

await browser.close()
await sql.end()
await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
if (checks.some(({ status }) => status === 'failed')) process.exit(1)
