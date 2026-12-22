import assert from 'node:assert/strict'
import type { Locator, Page } from '@playwright/test'
import { createDeferred } from '@sim/testing/helpers/deferred'
import {
  ADMIN,
  ADMIN_CHATS,
  CONNECTED,
  MEMBER,
  MEMBER_ADMIN_WORKSPACE,
  MEMBER_WRITE_WORKSPACE,
  NARROW,
  ORGANIZATION_ID,
  OUTSIDE_ORGANIZATION_ID,
  OWNER,
  WORKSPACES,
} from '@/scripts/org-redesign-e2e/fixture'
import {
  captureRequests,
  check,
  expect,
  notProvable,
  onHome,
  org,
  origin,
  PHONE,
  section,
  sql,
  url,
  withRestore,
  withSession,
} from '@/scripts/org-redesign-e2e/harness'
import {
  composer,
  holdChatSend,
  homeRegion,
  pageTurn,
  sidebar,
} from '@/scripts/org-redesign-e2e/locators'

/** The conversation's control for its resource panel: Open and Close chat panel. */
const panelToggle = (page: Page, action: 'Open' | 'Close') =>
  page.getByRole('button', { name: `${action} chat panel`, exact: true })
const anyPanelToggle = (page: Page) =>
  page.getByRole('button', { name: /^(Open|Close) chat panel$/ })
/** The composer's own field, which an open `@` menu hides from role queries while it keeps focus. */
const composerField = (page: Page) => page.locator('[data-elevation="composer"] textarea')
const homeUrl = url(org.home)
/** A new Assistant chat, where Home's Research sends its first message. */
const newAssistantChatUrl = url(`${org.newChat}?mode=assistant`)

/**
 * Real signals for the workspace activity read: a person-paused run in the member's write workspace, a
 * live run in their admin workspace, and a paused run in one they cannot open, which must not reach them.
 */
async function withWorkspaceActivity(run: () => Promise<void>) {
  const prefix = 'org-redesign-activity'
  const seeded = [
    { key: 'review', workspaceId: MEMBER_WRITE_WORKSPACE.id, name: 'Renewal approval' },
    { key: 'running', workspaceId: MEMBER_ADMIN_WORKSPACE.id, name: 'Invoice sync' },
    { key: 'hidden', workspaceId: WORKSPACES[4].id, name: 'Not for this member' },
  ]
  const cleanup = async () => {
    await sql`delete from workflow_execution_logs where id like ${`${prefix}-%`}`
    await sql`delete from workflow_execution_snapshots where id like ${`${prefix}-%`}`
    await sql`delete from workflow where id like ${`${prefix}-%`}`
  }
  try {
    for (const { key, workspaceId: scope, name } of seeded) {
      const workflowId = `${prefix}-${key}`
      await sql`insert into workflow (id, user_id, workspace_id, name, last_synced, created_at, updated_at)
        values (${workflowId}, ${OWNER.userId}, ${scope}, ${name}, now(), now(), now())`
      if (key === 'running') {
        await sql`insert into workflow_execution_snapshots (id, workflow_id, state_hash, state_data)
          values (${workflowId}, ${workflowId}, ${workflowId}, ${sql.json({})})`
        await sql`insert into workflow_execution_logs (id, workflow_id, workspace_id, execution_id, state_snapshot_id, level, status, trigger, started_at, execution_deadline_at)
          values (${workflowId}, ${workflowId}, ${scope}, ${workflowId}, ${workflowId}, 'info', 'running', 'api', now(), now() + interval '30 minutes')`
      } else {
        await sql`insert into paused_executions (id, workflow_id, execution_id, execution_snapshot, pause_points, total_pause_count)
          values (${workflowId}, ${workflowId}, ${workflowId}, ${sql.json({})}, ${sql.json({ approval: { resumeStatus: 'paused', pauseKind: 'human' } })}, 1)`
      }
    }
    await run()
  } finally {
    await cleanup()
  }
}

export async function homeChecks() {
  section('3 Home: members')
  // Chat follows the permission group, never the role, so every member here has Home
  // (app/(product)/_docs/org-parity.md).
  for (const persona of [MEMBER, CONNECTED, NARROW]) {
    await check(`${persona.key}: /home is their Home, listed in the nav`, async () => {
      await onHome(persona, async ({ page }) => {
        await expect(page).toHaveURL((address) => address.pathname === org.home)
        await expect(composer(page)).toBeVisible()
        await expect(page.getByRole('button', { name: 'Customize Home' })).toBeVisible()
        await expect(
          page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', {
            name: 'Home',
            exact: true,
          })
        ).toHaveCount(1)
      })
    })
  }
  await check(
    'Research on Home starts a new Assistant chat, which reopens at its own address in its mode',
    async () => {
      await onHome(MEMBER, async ({ page }) => {
        const mode = page.getByRole('main').getByRole('group', { name: 'Mode', exact: true })
        // Sim Search is Command K, so the switch offers Build and Research only.
        await expect(mode.getByRole('radio')).toHaveCount(2)
        await mode.getByRole('radio', { name: 'Research', exact: true }).check()
        await expect(homeRegion(page, 'Searches')).toBeVisible()
        await expect(composer(page)).toHaveAttribute(
          'placeholder',
          'Ask about your company’s knowledge…'
        )
        await composer(page).fill('Say hello from the Assistant')
        const send = await holdChatSend(page)
        await composer(page).press('Enter')
        let body: Record<string, unknown>
        try {
          await expect(page).toHaveURL(
            (address) =>
              address.pathname === org.newChat && address.searchParams.get('mode') === 'assistant'
          )
          body = (await send.sent).postDataJSON()
        } finally {
          send.release()
        }
        assert.equal(body.mode, 'assistant')
        assert.equal(body.organizationId, ORGANIZATION_ID)
        assert.equal(body.createNewChat, true)
        assert.equal(body.message, 'Say hello from the Assistant')
        await expect(page).toHaveURL((address) => address.pathname.startsWith(`${org.newChat}/`), {
          timeout: 30_000,
        })
        await expect(page.getByText('Hello from the scripted agent.')).toBeVisible({
          timeout: 30_000,
        })
        const chatId = new URL(page.url()).pathname.split('/').at(-1)
        assert(chatId, 'The chat has an id in its URL')
        await expect(
          sidebar(page)
            .getByRole('link', { name: /Scripted chat|Say hello/ })
            .first()
        ).toHaveAttribute('href', org.chat(chatId))
        await page.goto(url(org.chat(chatId)))
        await expect(page).toHaveURL(url(org.chat(chatId)))
        await expect(page.getByText('Hello from the scripted agent.')).toBeVisible()
        // The Assistant's composer offers no skills, where a Build chat's does.
        await expect(composer(page)).toHaveAttribute('placeholder', 'Ask a follow-up…')
        await expect(page.getByRole('button', { name: 'Skills', exact: true })).toHaveCount(0)
      })
    }
  )
  await check("workspace activity reaches a member only for the member's workspaces", async () => {
    await withWorkspaceActivity(async () => {
      await onHome(MEMBER, async ({ page }) => {
        const response = await page.request.get(
          url(`/api/organizations/${ORGANIZATION_ID}/home/workspace-activity`)
        )
        assert.equal(response.status(), 200)
        const body = await response.text()
        assert(!body.includes(WORKSPACES[4].id), 'Another workspace reached the member')
        assert(body.includes(MEMBER_WRITE_WORKSPACE.id), "The member's own workspace is missing")
      })
    })
  })
  await check('a member with no workspaces reads no workspace activity', async () => {
    await withSession(NARROW, async ({ page }) => {
      const reads = captureRequests(page, (request) =>
        request.url().includes('/home/workspace-activity')
      )
      await page.goto(homeUrl)
      await expect(page).toHaveURL((address) => address.pathname === org.home)
      await expect(sidebar(page).getByText('No workspaces yet')).toBeVisible()
      assert.deepEqual(reads, [], 'A member with no workspaces read workspace activity')
    })
  })

  section('3 Home: administrator')
  // Home's own behaviour, proved once for a viewer who has Home.
  await check('Home and a new Assistant chat keep separate drafts', async () => {
    await onHome(ADMIN, async ({ page }) => {
      await composer(page).fill('A draft on Home')
      await page.goto(newAssistantChatUrl)
      await expect(composer(page)).toHaveValue('')
      await composer(page).fill('A draft for the Assistant')
      await page.goto(homeUrl)
      await expect(composer(page)).toHaveValue('A draft on Home')
      await page.goto(newAssistantChatUrl)
      await expect(composer(page)).toHaveValue('A draft for the Assistant')
      await page.goto(homeUrl)
      await composer(page).fill('')
    })
  })
  await check(
    'Email and Calendar prompt to connect, with only the providers on offer',
    async () => {
      await withSession(ADMIN, async ({ page, context }) => {
        await context.route('https://accounts.google.com/**', (route) =>
          route.fulfill({ status: 200, contentType: 'text/html', body: 'Google stand-in' })
        )
        await page.goto(homeUrl)
        const email = homeRegion(page, 'Email')
        await expect(email.getByText('Connect your email', { exact: true })).toBeVisible()
        await expect(email.getByRole('button', { name: 'Gmail', exact: true })).toBeEnabled()
        await expect(email.getByRole('button', { name: 'Outlook', exact: true })).toHaveCount(0)
        const calendar = homeRegion(page, 'Calendar')
        await expect(calendar.getByText('Connect your calendar', { exact: true })).toBeVisible()
        await expect(
          calendar.getByRole('button', { name: 'Google Calendar', exact: true })
        ).toBeEnabled()
        // Both boxes come from one frame: Home's widgets paint as their reads land, so the column
        // can move between two separate reads.
        const measureCard = async (region: Locator, provider: string) => {
          const { card, connect } = await region
            .getByRole('button', { name: provider, exact: true })
            .evaluate(
              (button, section) => {
                const box = (node: Element) => {
                  const { x, y, width, height } = node.getBoundingClientRect()
                  return width && height ? { x, y, width, height } : null
                }
                return { card: box(section), connect: box(button) }
              },
              await region.elementHandle()
            )
          assert(card && connect, `The ${provider} card and its button are on screen`)
          assert(
            connect.y >= card.y && connect.y + connect.height <= card.y + card.height,
            `The ${provider} button leaves its card`
          )
          return card
        }
        const [mailCard, calendarCard] = [
          await measureCard(email, 'Gmail'),
          await measureCard(calendar, 'Google Calendar'),
        ]
        // Both prompts fill the shared widget height (connected-widget.module.css), so neither card
        // stands taller than the other wherever the columns place them.
        assert.equal(
          calendarCard.height,
          mailCard.height,
          `Calendar ${calendarCard.height}px and Email ${mailCard.height}px are meant to share the widget height`
        )
        await expect(calendar.getByRole('button', { name: 'Outlook', exact: true })).toHaveCount(0)
        const authorization = context.waitForEvent('request', (request) =>
          request.url().startsWith('https://accounts.google.com/')
        )
        await email.getByRole('button', { name: 'Gmail', exact: true }).click()
        const target = new URL((await authorization).url())
        assert.equal(target.searchParams.get('client_id'), process.env.GOOGLE_CLIENT_ID)
      })
    }
  )
  await check('Recents collapse repeats, and only a provider chip has a mark', async () => {
    const [before] =
      await sql`select sources from organization_search_history where user_id = ${ADMIN.userId} and organization_id = ${ORGANIZATION_ID}`
    const viewedAt = new Date().toISOString()
    const channel = (id: string) => ({
      url: `https://acme.slack.com/archives/C1/${id}`,
      title: '#candidates',
      connectorType: 'slack',
      viewedAt,
    })
    const sources = [
      channel('p3'),
      channel('p2'),
      { url: 'https://www.linkedin.example/in/someone', viewedAt },
      channel('p1'),
    ]
    await withRestore(
      () =>
        sql`update organization_search_history set sources = ${sql.json(before?.sources ?? [])} where user_id = ${ADMIN.userId} and organization_id = ${ORGANIZATION_ID}`,
      async () => {
        await sql`update organization_search_history set sources = ${sql.json(sources)} where user_id = ${ADMIN.userId} and organization_id = ${ORGANIZATION_ID}`
        await onHome(ADMIN, async (session) => {
          const { page } = session
          const recents = homeRegion(page, 'Recents')
          const links = recents.getByRole('link')
          await expect(links).toHaveCount(2)
          assert.deepEqual(await links.allInnerTexts(), ['#candidates', 'linkedin.example'])
          assert.equal(
            await links.first().getAttribute('href'),
            sources[0].url,
            'A collapsed chip must link its latest visit'
          )
          // The design owner's row draws a provider's mark and no favicon for a plain site.
          await expect(links.first().locator('svg, img').first()).toBeVisible()
          await expect(links.nth(1).locator('svg, img')).toHaveCount(0)
          const channelChip = links.first()
          await channelChip.hover()
          await recents.getByRole('button', { name: 'Remove #candidates from recents' }).click()
          await expect(links).toHaveCount(1)
          // The chip leaves at once and its visits are deleted one by one; a reload would abort that.
          await expect
            .poll(async () => {
              const [after] =
                await sql`select sources from organization_search_history where user_id = ${ADMIN.userId} and organization_id = ${ORGANIZATION_ID}`
              return after?.sources.map((source: { url: string }) => source.url)
            })
            .toEqual([sources[2].url])
          await page.reload()
          await expect(homeRegion(page, 'Email')).toBeVisible()
          await session.settle()
          assert.deepEqual(await recents.getByRole('link').allInnerTexts(), ['linkedin.example'])
        })
      }
    )
  })
  await check("a builder's Home does not jump from its skeleton to its content", async () => {
    await withSession(ADMIN, async (session) => {
      const { page } = session
      await page.addInitScript(() => {
        let shift = 0
        new PerformanceObserver((entries) => {
          for (const entry of entries.getEntries() as (PerformanceEntry & {
            value: number
            hadRecentInput: boolean
          })[]) {
            if (!entry.hadRecentInput) shift += entry.value
          }
        }).observe({ type: 'layout-shift', buffered: true })
        ;(window as Window & { homeLayoutShift?: () => number }).homeLayoutShift = () => shift
      })
      await page.goto(homeUrl)
      await expect(page.getByRole('main')).toBeVisible()
      await session.settle()
      const shift = await page.evaluate(() =>
        (window as Window & { homeLayoutShift?: () => number }).homeLayoutShift?.()
      )
      // 0.25 is where Core Web Vitals calls a page's shift poor.
      assert.ok((shift ?? 0) < 0.25, `Home shifted by ${shift} as it loaded`)
    })
  })
  await check("Home's sections stack without overlapping on a phone", async () => {
    await withSession(
      ADMIN,
      async (session) => {
        const { page } = session
        await page.goto(homeUrl)
        await expect(homeRegion(page, 'Email')).toBeVisible()
        await session.settle()
        const boxes = await page
          .getByRole('main')
          .getByRole('region')
          .evaluateAll((regions) =>
            regions
              .filter((region) => region.matches('section'))
              .map((region) => {
                const { top, bottom } = region.getBoundingClientRect()
                const contentBottom = Math.max(
                  bottom,
                  ...[...region.children].map((child) => child.getBoundingClientRect().bottom)
                )
                return { name: region.getAttribute('aria-label'), top, bottom: contentBottom }
              })
              .sort((a, b) => a.top - b.top)
          )
        assert.ok(boxes.length > 1, 'Home has no sections to compare')
        for (const [index, box] of boxes.slice(1).entries()) {
          const above = boxes[index]
          assert.ok(
            above.bottom <= box.top + 1,
            `${above.name} runs ${Math.round(above.bottom - box.top)}px into ${box.name}`
          )
        }
      },
      { viewport: PHONE }
    )
  })
  await check('Home, a chat and Settings each name one main region', async () => {
    await withSession(ADMIN, async ({ page }) => {
      for (const path of [
        org.home,
        org.chat(ADMIN_CHATS.agent.id),
        org.settingsSection('general'),
      ]) {
        await page.goto(url(path))
        await expect(page.getByRole('main')).toHaveCount(1)
      }
    })
  })
  section('3 Home: admin')
  await check(
    'the chart reads its widest window once, and a range change reads nothing',
    async () => {
      await withSession(ADMIN, async (session) => {
        const { page } = session
        await page.goto(homeUrl)
        const chart = homeRegion(page, 'Tasks run')
        await expect(chart.locator('[data-plot="home-activity"]')).toBeVisible()
        await session.settle()
        const reads = () =>
          session.requests
            .map(({ path }) => path)
            .filter((path) => path.includes('/usage/activity/summary'))
        const days = (path: string) => {
          const query = new URL(path, origin).searchParams
          return (
            (Date.parse(String(query.get('endDate'))) -
              Date.parse(String(query.get('startDate')))) /
              86_400_000 +
            1
          )
        }
        // One read covers every range the menu offers, so the first one shown is already in it.
        assert.deepEqual(reads().map(days), [90], 'Home did not read its window once')
        const choose = async (from: string, to: string) => {
          await chart.getByRole('button', { name: `Range: ${from}` }).click()
          await page.getByRole('menuitemradio', { name: to }).click()
          await expect(chart.getByRole('button', { name: `Range: ${to}` })).toBeVisible()
          await expect(chart.locator('[data-plot="home-activity"]')).toBeVisible()
          await session.settle()
        }
        await choose('Last 7 days', 'Last 30 days')
        assert.deepEqual(reads().map(days), [90], 'A wider range read again')
        await choose('Last 30 days', 'Last 7 days')
        assert.deepEqual(reads().map(days), [90], 'A narrower range read again')
      })
    }
  )
  await check('the workspace activity read refuses another organization', async () => {
    await onHome(ADMIN, async ({ page }) => {
      const response = await page.request.get(
        url(`/api/organizations/${OUTSIDE_ORGANIZATION_ID}/home/workspace-activity`)
      )
      assert.equal(response.status(), 404)
    })
  })
  await check(
    'the agent composer with its tools and the Tasks run chart, without Suggested actions',
    async () => {
      await onHome(ADMIN, async ({ page }) => {
        await expect(page).toHaveURL(homeUrl)
        await expect(page.getByRole('heading', { level: 1 })).toContainText(', Ada')
        await expect(composer(page)).toBeVisible()
        await expect(page.getByRole('button', { name: 'Add attachment' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Attach file' })).toBeVisible()
        await expect(page.getByRole('button', { name: /Skills/ }).first()).toBeVisible()
        await expect(page.getByText('Suggested actions', { exact: true })).toHaveCount(0)
        await expect(homeRegion(page, 'Tasks run')).toBeVisible()
        await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeDisabled()
      })
    }
  )
  await check('an agent turn streams, keeps its route, and Stop ends it', async () => {
    await onHome(ADMIN, async ({ page }) => {
      await composer(page).fill('Count slowly from 1 to 50, one number per line.')
      const posted = page.waitForRequest(
        (request) => request.method() === 'POST' && request.url().endsWith('/api/mothership/chat')
      )
      await composer(page).press('Enter')
      const body = (await posted).postDataJSON()
      assert.equal(body.mode ?? 'agent', 'agent')
      await expect(page).toHaveURL(/\/chat\/[^/?]+/, { timeout: 30_000 })
      const stop = page.getByRole('button', { name: 'Stop response', exact: true })
      await expect(stop).toBeVisible()
      await stop.click()
      await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeVisible({
        timeout: 30_000,
      })
    })
  })
  await check(
    'Assistant hides the resource toggle until a resource; a builder always has it',
    async () => {
      await withSession(MEMBER, async ({ page }) => {
        await page.goto(newAssistantChatUrl)
        await expect(composer(page)).toBeVisible()
        await expect(anyPanelToggle(page)).toHaveCount(0)
      })
      await withSession(ADMIN, async ({ page }) => {
        await page.goto(url(org.chat(ADMIN_CHATS.agent.id)))
        await expect(composer(page)).toBeVisible()
        await page.goto(homeUrl)
        await expect(composer(page)).toBeVisible()
        await expect(panelToggle(page, 'Open')).toHaveCount(0)
        await page.goBack()
        await panelToggle(page, 'Open').click()
        await expect(page.getByRole('complementary', { name: 'Chat panel' })).toBeVisible()
        await panelToggle(page, 'Close').click()
        await expect(panelToggle(page, 'Open')).toBeVisible()
      })
    }
  )
  await check("on a phone a builder's empty chat keeps the toggle in its own row", async () => {
    await withSession(
      ADMIN,
      async ({ page }) => {
        const anyToggle = anyPanelToggle(page)
        await page.goto(url(org.chat(ADMIN_CHATS.agent.id)))
        await expect(composer(page)).toBeVisible()
        await expect(anyToggle).toBeVisible()
        const firstMessage = page.getByText(/^About /).first()
        await expect(firstMessage).toBeVisible()
        const toggleBox = await anyToggle.boundingBox()
        const messageBox = await firstMessage.boundingBox()
        assert(toggleBox && messageBox, 'The toggle and the first message are both laid out')
        assert(
          messageBox.y >= toggleBox.y + toggleBox.height,
          "The transcript starts below the toggle's row"
        )
      },
      { viewport: PHONE }
    )
    await withSession(
      MEMBER,
      async ({ page }) => {
        await page.goto(newAssistantChatUrl)
        await expect(composer(page)).toBeVisible()
        await expect(anyPanelToggle(page)).toHaveCount(0)
      },
      { viewport: PHONE }
    )
  })
  await check('a /skill or @mention sent before its list lands waits for the list', async () => {
    await withSession(ADMIN, async ({ page }) => {
      const skillsHeld = createDeferred<void>()
      // The product reads every skill in one organization-wide mentions read.
      await page.route(
        /\/api\/organizations\/[^/]+\/mentions\?(?=.*family=skills)/,
        async (route) => {
          await skillsHeld.promise
          await route.continue()
        }
      )
      const sends = captureRequests(
        page,
        (request) => request.method() === 'POST' && request.url().endsWith('/api/mothership/chat')
      )
      await page.goto(homeUrl)
      await composer(page).fill('/review this')
      await composer(page).press('Enter')
      // The composer frame carries these states itself, which a `has` filter (searched only inside
      // each candidate) cannot see, so the selectors name the frame or an ancestor of it.
      await expect(
        page.locator(
          '[aria-busy="true"]:has([data-elevation="composer"] textarea), [data-elevation="composer"][aria-busy="true"]:has(textarea)'
        )
      ).toHaveCount(1)
      await expect(composer(page)).toBeEditable()
      await expect(
        page.locator('[inert]:has([data-elevation="composer"]), [data-elevation="composer"][inert]')
      ).toHaveCount(0)
      await pageTurn(page)
      assert.deepEqual(sends, [], 'The message waits for the skill lists')
      skillsHeld.resolve()
      await expect.poll(() => sends.length, { timeout: 30_000 }).toBeGreaterThan(0)
    })
    await withSession(ADMIN, async ({ page }) => {
      const listsHeld = createDeferred<void>()
      await page.route(/\/api\/organizations\/[^/]+\/mentions/, async (route) => {
        await listsHeld.promise
        await route.continue()
      })
      await page.goto(homeUrl)
      await composer(page).click()
      await composer(page).pressSequentially('@op')
      const loading = page.getByRole('status').filter({ hasText: /^Loading$/ })
      await expect(loading).toBeVisible()
      const field = composerField(page)
      await expect(field).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(field).toHaveValue('@op')
      await expect(loading).toBeVisible()
      await page.keyboard.type('e')
      await expect(field).toHaveValue('@ope')
      listsHeld.resolve()
      await expect(loading).toHaveCount(0)
      await page.keyboard.press('Enter')
      await expect(field).toHaveValue(/Operations/)
    })
  })
  // Legacy Home was a new chat with a resource panel, so a saved Home link with one opens a new
  // chat. A search a chat ran no longer takes a panel tab: its results open in Command K.
  await check('a legacy Home link with a resource opens a new chat with its query', async () => {
    await withSession(ADMIN, async ({ page }) => {
      const resource = `search:organization:${ORGANIZATION_ID}`
      await page.goto(url(`${org.home}?${new URLSearchParams({ q: 'parts', resource })}`))
      await expect(page).toHaveURL(
        (address) => address.pathname === org.newChat && address.searchParams.get('q') === 'parts'
      )
      await expect(composer(page)).toBeVisible()
    })
  })
  notProvable('Plan chip', 'Only for platform superusers, which needs a platform admin fixture')
  notProvable('Mic with permission help', 'Headless Chromium exposes no speech recognition to test')
}
