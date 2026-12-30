import type { ServerResponse } from 'node:http'
import type { Page } from '@playwright/test'
import { expect, ignorePageClosed, shellDialog, test } from './harness'
import { serveSignedIn } from './session-fixture'

/**
 * Sim offers to record a meeting on the person's calendar as it begins, in its own pill rather than
 * a notification that goes by itself, records only once asked, and names the meeting it offered so
 * that Sim links the recording to it.
 */

const ORGANIZATION = 'org-e2e'
const MEETINGS = `/api/organizations/${ORGANIZATION}/meetings`
const EVENT = { provider: 'google', calendarId: 'me@example.test', eventId: 'weekly' } as const

function answerJson(response: ServerResponse, body: unknown, status = 200): true {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(body))
  return true
}

test('offers to record a meeting as it begins, and starts it linked only once asked', async ({
  desktop,
}) => {
  test.setTimeout(90_000)
  const starts: unknown[] = []
  const server = await serveSignedIn({
    page: '<!doctype html><title>Sim</title><main>Home</main>',
    handle: async (request, response, url) => {
      if (url.pathname === '/api/auth/get-session') {
        return answerJson(response, {
          user: { id: 'fixture-user' },
          session: { id: 'fixture-session', activeOrganizationId: ORGANIZATION },
        })
      }
      if (url.pathname === `${MEETINGS}/recording-policy`) {
        return answerJson(response, { policy: { consentReminder: false, keepsAudio: false } })
      }
      if (url.pathname === `${MEETINGS}/upcoming-events`) {
        const now = Date.now()
        return answerJson(response, {
          events: [
            {
              ...EVENT,
              title: 'Weekly sync',
              startsAt: new Date(now + 60_000).toISOString(),
              endsAt: new Date(now + 31 * 60_000).toISOString(),
            },
          ],
          complete: true,
        })
      }
      if (url.pathname === MEETINGS && request.method === 'POST') {
        let body = ''
        for await (const chunk of request) body += chunk.toString()
        starts.push(JSON.parse(body))
        // Goes no further than the start: what follows needs a microphone.
        return answerJson(response, { error: 'Recording is turned off' }, 403)
      }
      return false
    },
  })
  try {
    const { app } = await desktop.launch({ origin: server.origin })
    const hasMeetings = await app.evaluate(() => {
      const [major = 0, minor = 0] = process.getSystemVersion().split('.').map(Number)
      return process.platform === 'darwin' && (major > 14 || (major === 14 && minor >= 2))
    })
    test.skip(!hasMeetings, 'Recording meetings needs macOS 14.2')

    let pill: Page | undefined
    await expect
      .poll(
        () => {
          pill = app.windows().find((page) => page.url().includes('meeting-pill.html'))
          return pill !== undefined
        },
        { timeout: 30_000 }
      )
      .toBe(true)
    if (!pill) throw new Error('No pill')
    await expect(pill.getByText('Record Weekly sync?')).toBeVisible()
    await expect(pill.getByRole('button', { name: 'Not now' })).toBeVisible()
    expect(starts).toEqual([])

    await pill.getByRole('button', { name: 'Record', exact: true }).click()
    await expect.poll(() => starts.length, { timeout: 15_000 }).toBe(1)
    expect(starts[0]).toMatchObject({ calendarEvent: EVENT, takeover: false })
    // Answered, so that nothing is left open as the app quits.
    const refusal = await shellDialog(app, 'Meeting notes are turned off for you.')
    await refusal.getByRole('button', { name: 'OK', exact: true }).click().catch(ignorePageClosed)
    const pillShown = () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some(
          (win) => win.webContents.getURL().includes('meeting-pill.html') && win.isVisible()
        )
      )
    await expect.poll(pillShown).toBe(false)
  } finally {
    await server.close()
  }
})
