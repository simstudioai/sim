import assert from 'node:assert/strict'
import type { Locator, Page } from '@playwright/test'
import { workspaceEntry } from '@/lib/navigation/paths'
import {
  ADMIN,
  ADMIN_CHATS,
  CONNECTED,
  MEMBER,
  MEMBER_ADMIN_WORKSPACE,
  MEMBER_CHATS,
  MEMBER_WRITE_WORKSPACE,
  NARROW,
  ORGANIZATION_ID,
  ORGANIZATION_NAME,
  STANDARD_GROUP_ID,
  WORKSPACES,
} from '@/scripts/org-redesign-e2e/fixture'
import {
  check,
  expect,
  notProvable,
  onHome,
  org,
  PHONE,
  section,
  sql,
  url,
  withRestore,
  withSession,
} from '@/scripts/org-redesign-e2e/harness'
import {
  accountChip,
  clipboard,
  composer,
  dialog,
  hydrated,
  leaveRow,
  mainNav,
  menuEntry,
  navigateWithinDocument,
  navLabels,
  openMenu,
  openOrgCard,
  openRailChatMenu,
  openRowMenu,
  orgCard,
  orgChip,
  pageTurn,
  railLink,
  railRegion,
  railRow,
  railSection,
  revealRailChat,
  sidebar,
} from '@/scripts/org-redesign-e2e/locators'

const helpMenu = (page: Page) =>
  openMenu(
    sidebar(page).getByRole('button', { name: 'Help', exact: true }),
    page.getByRole('menu', { name: 'Help', exact: true })
  )

export async function sidebarChecks() {
  section('2 Sidebar: nav')
  // Links is a Settings section on the product, not a nav row (app/(product)/_docs/org-parity.md:289),
  // and Sim Search is Command K, opened by the sidebar's Search button (docs/platform-brief.md L489).
  // Home is for everyone who may chat, whatever their role (org-parity.md, "Home page gate").
  // The live suite's landing spec checks the seeded owner, admin and member with People on; only
  // this suite has a member of a narrower group, and People off.
  for (const [persona, rows] of [[NARROW, ['Home', 'Connect']]] as const) {
    await check(`${persona.key}: nav rows in today's order`, async () => {
      await onHome(persona, async ({ page }) => {
        assert.deepEqual(await navLabels(page), rows)
      })
    })
  }
  await check('the current row is lit on descendants, and none on an agent chat', async () => {
    await withSession(ADMIN, async ({ page }) => {
      await page.goto(url(org.integration('gmail')))
      await expect(
        mainNav(page).getByRole('link', { name: 'Connect', exact: true })
      ).toHaveAttribute('aria-current', 'page')
      await page.goto(url(org.chat(ADMIN_CHATS.agent.id)))
      // The open chat's own row in the Chats section is current; no destination row is. A scoped
      // locator matches ancestors only below its scope, so the sections are named without the nav.
      await expect(railLink(page, ADMIN_CHATS.agent.title)).toHaveAttribute('aria-current', 'page')
      await expect(mainNav(page).locator('[aria-current="page"]:not(section *)')).toHaveCount(0)
    })
  })
  await check(
    'right click on a nav row: Copy link and Open in new tab with the full URL',
    async () => {
      await onHome(MEMBER, async ({ page, context }) => {
        const row = mainNav(page).getByRole('link', { name: 'Connect', exact: true })
        await row.click({ button: 'right' })
        await menuEntry(page, 'Copy link').click()
        await expect.poll(() => clipboard(page)).toBe(url(org.connect))
        await row.click({ button: 'right' })
        const popup = context.waitForEvent('page')
        await menuEntry(page, 'Open in new tab').click()
        await expect(await popup).toHaveURL(url(org.connect))
      })
    }
  )
  await check('hover warms Connect through its own reads', async () => {
    await withSession(MEMBER, async (session) => {
      const { page } = session
      // Home reads the member's accounts itself, so the hover starts from a chat, which does not.
      await page.goto(url(org.chat(MEMBER_CHATS.agent.id)))
      await session.settle()
      assert(
        !session.requests.some(({ path }) => path.includes('/connected-accounts')),
        'A chat must not read the accounts the hover is meant to warm'
      )
      session.requests.length = 0
      await mainNav(page).getByRole('link', { name: 'Connect', exact: true }).hover()
      await expect
        .poll(() => session.requests.some(({ path }) => path.includes('/connected-accounts')))
        .toBe(true)
    })
  })

  section('2 Sidebar: rail chrome')
  // The collapsed icon rail, its flyouts and tooltips, drag and arrow-key resizing, saved widths and
  // the desktop hover peek are gone by product decision (app/(product)/_docs/org-parity.md:278-280): the
  // sidebar has one width and collapses to its opener control.
  await check(
    'collapse button and Mod+B toggle the sidebar, kept by cookie with no flash',
    async () => {
      await onHome(ADMIN, async ({ page, context }) => {
        const rail = sidebar(page)
        const opener = page.getByRole('button', { name: 'Expand sidebar', exact: true })
        await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
        await expect(rail).toBeHidden()
        await expect(opener).toBeVisible()
        await expect
          .poll(
            async () => (await context.cookies()).find((c) => c.name === 'sidebar_collapsed')?.value
          )
          .toBe('1')
        const html = await (await context.request.get(url(org.home))).text()
        assert(/aria-label="Platform sidebar"/.test(html), 'The sidebar is in the document')
        assert(/data-sidebar-collapsed="true"/.test(html), 'The server rendered it collapsed')
        await page.reload()
        await expect(rail).toBeHidden()
        await expect(opener).toBeVisible()
        // The server renders the collapsed rail before the shortcut listens, so a press before
        // hydration does nothing: press again only while the rail is still hidden.
        await page.locator('body').click({ position: { x: 700, y: 20 } })
        await expect(async () => {
          if (await rail.isHidden()) await page.keyboard.press('Control+b')
          await expect(rail).toBeVisible({ timeout: 1_000 })
        }).toPass()
        await composer(page).click()
        await page.keyboard.press('Control+b')
        await expect(rail).toBeVisible()
      })
    }
  )
  for (const theme of ['light', 'dark'] as const) {
    await check(`Home and Links paint one canvas (${theme})`, async () => {
      await withSession(
        ADMIN,
        async ({ page }) => {
          const canvasBehind = (target: Locator) =>
            target.evaluate((node) => {
              for (let at: Element | null = node; at; at = at.parentElement) {
                const color = getComputedStyle(at).backgroundColor
                if (color !== 'rgba(0, 0, 0, 0)') return color
              }
              return null
            })
          await page.goto(url(org.home))
          const home = await canvasBehind(page.getByRole('heading', { level: 1, name: /^Good / }))
          await page.goto(url(org.simLinks))
          const links = await canvasBehind(page.getByRole('heading', { level: 1, name: 'Links' }))
          assert.equal(home, links)
        },
        { theme }
      )
    })
  }
  await check(
    'the sidebar stays mounted at one width moving to and from a workspace, with no frame between',
    async () => {
      const railWidths = (page: Page) => page.evaluate(() => window.railWidths ?? [])
      await withSession(ADMIN, async (session) => {
        const { page } = session
        await page.addInitScript(() => {
          const seen = new Set<string>()
          const record = () => {
            for (const rail of document.querySelectorAll('aside[aria-label="Platform sidebar"]')) {
              const width = Math.round(rail.getBoundingClientRect().width)
              if (width > 0) seen.add(`${rail.getAttribute('aria-label')}:${width}`)
            }
            window.railWidths = [...seen]
            requestAnimationFrame(record)
          }
          requestAnimationFrame(record)
        })
        await page.goto(url(org.home))
        await expect(sidebar(page)).toBeVisible()
        const inDocument = await navigateWithinDocument(page, () =>
          railLink(page, MEMBER_ADMIN_WORKSPACE.name).click()
        )
        await expect(page).toHaveURL(
          (address) => address.pathname.startsWith(workspaceEntry(MEMBER_ADMIN_WORKSPACE.id)),
          { timeout: 45_000 }
        )
        await expect(sidebar(page)).toBeVisible()
        await expect(railLink(page, MEMBER_ADMIN_WORKSPACE.name)).toHaveAttribute(
          'aria-current',
          'page'
        )
        assert(await inDocument(), 'The move to /workspace reloaded the page')
        await page.goBack()
        await expect(page).toHaveURL(url(org.home), { timeout: 45_000 })
        await expect(sidebar(page)).toBeVisible()
        assert(await inDocument(), 'The move back to /o reloaded the page')
        // The recorder samples every frame, so one after Home has finished loading sees its layout.
        await session.contentReady()
        await pageTurn(page)
        const widths = await railWidths(page)
        assert.equal(widths.length, 1, `The sidebar changed width: ${widths.join(', ')}`)
      })
    }
  )
  await check('on a phone the sidebar is a drawer that opens and closes', async () => {
    await onHome(
      MEMBER,
      async ({ page }) => {
        await expect(
          page.getByRole('button', { name: 'Collapse sidebar', exact: true })
        ).toBeHidden()
        const drawer = dialog(page, 'Navigation drawer')
        await expect(drawer).toBeHidden()
        await page.getByRole('button', { name: 'Expand sidebar', exact: true }).tap()
        await expect(drawer).toBeVisible()
        const connect = mainNav(page).getByRole('link', { name: 'Connect', exact: true })
        await expect(connect).toBeVisible()
        await connect.tap()
        await expect(page).toHaveURL(url(org.connect))
        await expect(drawer).toBeHidden()
      },
      { viewport: PHONE }
    )
  })
  await check('the sidebar swaps to Settings navigation and back', async () => {
    await withSession(MEMBER, async ({ page }) => {
      await page.goto(url(org.settingsSection('general')))
      await expect(mainNav(page)).toBeHidden()
      await expect(sidebar(page).getByRole('link', { name: 'Members', exact: true })).toBeVisible()
      await sidebar(page).getByRole('button', { name: 'Back to app', exact: true }).click()
      await expect(page).toHaveURL((address) => address.pathname === org.home)
      await expect(composer(page)).toBeVisible()
    })
  })
  notProvable('Impersonation banner', 'Needs an admin impersonation session')

  section('2 Sidebar: org card')
  await check(
    'chip names the organization; the card counts its people, and a member gets Settings and no Invite',
    async () => {
      await onHome(MEMBER, async ({ page }) => {
        await expect(orgChip(page)).toContainText(ORGANIZATION_NAME)
        const card = await openOrgCard(page)
        await expect(card.getByText(ORGANIZATION_NAME, { exact: true })).toBeVisible()
        await expect(card.getByText(/^\d+ (person|people)$/)).toBeVisible()
        await expect(card.getByRole('button', { name: 'Invite', exact: true })).toHaveCount(0)
        await card.getByRole('button', { name: 'Settings', exact: true }).click()
        await expect(page).toHaveURL(url(org.settingsSection('members')))
      })
    }
  )
  await check('Invite follows the default group, and an admin invites when it allows', async () => {
    await onHome(ADMIN, async ({ page }) => {
      await openOrgCard(page)
      await expect(orgCard(page).getByRole('button', { name: 'Invite', exact: true })).toHaveCount(
        0
      )
      await sql`update permission_group set config = config - 'disableInvitations' where id = ${STANDARD_GROUP_ID}`
      await page.reload()
      await openOrgCard(page)
      await orgCard(page).getByRole('button', { name: 'Invite', exact: true }).click()
      const modal = dialog(page, 'Invite people')
      await expect(modal).toBeVisible()
      const field = modal.getByRole('textbox', { name: 'Email addresses' })
      await field.fill(`invitee@org-redesign.test`)
      await field.press('Enter')
      await expect(
        modal.getByRole('combobox', { name: 'Role' }).or(modal.getByLabel('Role')).first()
      ).toBeVisible()
      await field.fill('refused@org-redesign.test')
      await field.press('Enter')
      await expect(modal.getByRole('button', { name: 'Send invites' })).toBeEnabled()
      await page.route('**/api/workspaces/invitations/batch', (route) =>
        route.fulfill({
          json: {
            success: false,
            successful: ['invitee@org-redesign.test'],
            added: [],
            failed: [{ email: 'refused@org-redesign.test', error: 'Seat limit reached' }],
            invitations: [],
          },
        })
      )
      await modal.getByRole('button', { name: 'Send invites' }).click()
      await expect(modal.getByRole('alert')).toBeVisible()
      await expect(modal.getByText('refused@org-redesign.test')).toBeVisible()
      await expect(modal.getByText('invitee@org-redesign.test')).toHaveCount(0)
      await modal.getByRole('button', { name: 'Cancel' }).click()
      await expect(modal).toHaveCount(0)
    }).finally(
      () =>
        sql`update permission_group set config = config || '{"disableInvitations":true}'::jsonb where id = ${STANDARD_GROUP_ID}`
    )
  })

  section('2 Sidebar: workspaces')
  await check('a member sees only their workspaces, and no + to add one', async () => {
    await onHome(MEMBER, async ({ page }) => {
      await expect(
        sidebar(page).getByRole('link', { name: MEMBER_ADMIN_WORKSPACE.name })
      ).toBeVisible()
      await expect(
        sidebar(page).getByRole('link', { name: MEMBER_WRITE_WORKSPACE.name })
      ).toBeVisible()
      await expect(railLink(page, 'Finance')).toHaveCount(0)
      await expect(
        railRegion(page, 'Workspaces').getByRole('button', { name: 'Add workspace', exact: true })
      ).toHaveCount(0)
    })
  })
  await check('no workspaces says so', async () => {
    await onHome(NARROW, async ({ page }) => {
      await expect(sidebar(page).getByText('No workspaces yet')).toBeVisible()
    })
  })
  await check(
    'an admin sees every workspace listed, and the section collapses and reopens',
    async () => {
      await onHome(ADMIN, async ({ page }) => {
        const region = railRegion(page, 'Workspaces')
        for (const workspace of WORKSPACES)
          await expect(region.getByRole('link', { name: workspace.name, exact: true })).toHaveCount(
            1
          )
        const last = railLink(page, WORKSPACES[6].name)
        await last.scrollIntoViewIfNeeded()
        await expect(last).toBeVisible()
        await hydrated(page)
        await railSection(page, 'Workspaces').click()
        await expect(railLink(page, WORKSPACES[0].name)).toBeHidden()
        await railSection(page, 'Workspaces').click()
        await expect(railLink(page, WORKSPACES[0].name)).toBeVisible()
      })
    }
  )
  await check(
    'workspace menu: Pin, Rename only for a workspace admin, Copy link, Open in new tab',
    async () => {
      await onHome(MEMBER, async ({ page, context }) => {
        const writeMenu = await openRowMenu(page, MEMBER_WRITE_WORKSPACE.name)
        await expect(writeMenu.getByRole('menuitem')).toHaveText([
          'Pin',
          'Copy link',
          'Open in new tab',
        ])
        await page.keyboard.press('Escape')
        const adminMenu = await openRowMenu(page, MEMBER_ADMIN_WORKSPACE.name)
        await expect(adminMenu.getByRole('menuitem')).toHaveText([
          'Pin',
          'Rename',
          'Copy link',
          'Open in new tab',
        ])
        const pinned = railRow(page, MEMBER_ADMIN_WORKSPACE.name).getByRole('img', {
          name: 'Pinned',
        })
        await menuEntry(page, 'Pin').click()
        await leaveRow(page)
        await expect(pinned).toBeVisible()
        await openRowMenu(page, MEMBER_ADMIN_WORKSPACE.name)
        await menuEntry(page, 'Unpin').click()
        await leaveRow(page)
        await expect(pinned).toHaveCount(0)
        await openRowMenu(page, MEMBER_ADMIN_WORKSPACE.name)
        const popup = context.waitForEvent('page')
        await menuEntry(page, 'Open in new tab').click()
        await expect(await popup).toHaveURL((address) =>
          address.pathname.startsWith(workspaceEntry(MEMBER_ADMIN_WORKSPACE.id))
        )
      })
    }
  )
  await check('an admin creates a workspace and enters it', () =>
    withRestore(
      () => sql`delete from workspace where name = 'Created in acceptance'`,
      () =>
        onHome(ADMIN, async ({ page }) => {
          await railRegion(page, 'Workspaces')
            .getByRole('button', { name: 'Add workspace', exact: true })
            .click()
          const modal = dialog(page, 'Create workspace')
          await modal.getByRole('textbox', { name: 'Workspace name' }).fill('Created in acceptance')
          await modal.getByRole('button', { name: 'Create workspace', exact: true }).click()
          await expect(page).toHaveURL(
            (address) => /^\/workspace\/[^/]+\/workflows$/.test(address.pathname),
            { timeout: 45_000 }
          )
          await expect(railLink(page, 'Created in acceptance')).toHaveAttribute(
            'aria-current',
            'page'
          )
        })
    )
  )
  await check('rename a workspace from its menu', () =>
    withRestore(
      () =>
        sql`update workspace set name = ${MEMBER_ADMIN_WORKSPACE.name} where id = ${MEMBER_ADMIN_WORKSPACE.id}`,
      () =>
        onHome(MEMBER, async ({ page }) => {
          await openRowMenu(page, MEMBER_ADMIN_WORKSPACE.name)
          await menuEntry(page, 'Rename').click()
          const modal = dialog(page, 'Rename workspace')
          const field = modal.getByRole('textbox', { name: 'Workspace name' })
          await field.fill('Operations East')
          await modal.getByRole('button', { name: 'Save', exact: true }).click()
          await expect(sidebar(page).getByRole('link', { name: 'Operations East' })).toBeVisible()
          await openRowMenu(page, 'Operations East')
          await menuEntry(page, 'Rename').click()
          await dialog(page, 'Rename workspace')
            .getByRole('textbox', { name: 'Workspace name' })
            .fill(MEMBER_ADMIN_WORKSPACE.name)
          await dialog(page, 'Rename workspace')
            .getByRole('button', { name: 'Save', exact: true })
            .click()
          await expect(
            sidebar(page).getByRole('link', { name: MEMBER_ADMIN_WORKSPACE.name })
          ).toBeVisible()
        })
    )
  )

  section('2 Sidebar: chats')
  await check(
    'every row links to its chat, whatever its mode, and an empty list says so',
    async () => {
      await onHome(MEMBER, async ({ page }) => {
        await expect(await revealRailChat(page, MEMBER_CHATS.assistant.title)).toHaveAttribute(
          'href',
          org.chat(MEMBER_CHATS.assistant.id)
        )
      })
      await onHome(ADMIN, async ({ page }) => {
        await expect(await revealRailChat(page, ADMIN_CHATS.agent.title)).toHaveAttribute(
          'href',
          org.chat(ADMIN_CHATS.agent.id)
        )
      })
      await onHome(NARROW, async ({ page }) => {
        await expect(sidebar(page).getByText('No chats yet')).toBeVisible()
      })
    }
  )
  await check('unread dot, hidden on the chat itself; Mark read and Mark unread work', async () => {
    await onHome(MEMBER, async ({ page }) => {
      const title = MEMBER_CHATS.unread.title
      const unread = railRow(page, title).getByRole('img', { name: 'Unread' })
      await revealRailChat(page, title)
      await leaveRow(page)
      await expect(unread).toBeVisible()
      await openRailChatMenu(page, title)
      await menuEntry(page, 'Mark read').click()
      await leaveRow(page)
      await expect(unread).toHaveCount(0)
      await openRailChatMenu(page, title)
      await menuEntry(page, 'Mark unread').click()
      await leaveRow(page)
      await expect(unread).toBeVisible()
      await railLink(page, title).click()
      await expect(page).toHaveURL(
        (address) => address.pathname === org.chat(MEMBER_CHATS.unread.id)
      )
      await leaveRow(page)
      await expect(unread).toHaveCount(0)
    })
  })
  await check('menu: right click opens it; Copy link, Pin, Rename and Open in new tab work', () =>
    withRestore(
      () =>
        sql`update copilot_chats set title = ${MEMBER_CHATS.assistant.title} where id = ${MEMBER_CHATS.assistant.id}`,
      () =>
        onHome(MEMBER, async ({ page, context }) => {
          const title = MEMBER_CHATS.assistant.title
          const row = await revealRailChat(page, title)
          await hydrated(page)
          await row.click({ button: 'right' })
          await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText([
            'Pin',
            'Rename',
            'Mark unread',
            'Copy link',
            'Open in new tab',
            'Archive',
          ])
          await menuEntry(page, 'Copy link').click()
          await expect.poll(() => clipboard(page)).toBe(url(org.chat(MEMBER_CHATS.assistant.id)))
          await openRailChatMenu(page, title)
          await menuEntry(page, 'Pin').click()
          await leaveRow(page)
          await expect(railRow(page, title).getByRole('img', { name: 'Pinned' })).toBeVisible()
          await openRailChatMenu(page, title)
          await menuEntry(page, 'Unpin').click()
          await openRailChatMenu(page, title)
          await menuEntry(page, 'Rename').click()
          const modal = dialog(page, 'Rename chat')
          await modal.getByRole('textbox', { name: 'Chat name' }).fill(`${title} renamed`)
          await modal.getByRole('button', { name: 'Save', exact: true }).click()
          await openRailChatMenu(page, `${title} renamed`)
          const popup = context.waitForEvent('page')
          await menuEntry(page, 'Open in new tab').click()
          await expect(await popup).toHaveURL(url(org.chat(MEMBER_CHATS.assistant.id)))
          await openRailChatMenu(page, `${title} renamed`)
          await menuEntry(page, 'Rename').click()
          await modal.getByRole('textbox', { name: 'Chat name' }).fill(title)
          await modal.getByRole('button', { name: 'Save', exact: true }).click()
          await revealRailChat(page, title)
        })
    )
  )
  await check('archiving the open chat returns Home', async () => {
    await withSession(MEMBER, async ({ page }) => {
      const { id, title } = MEMBER_CHATS.removable
      await page.goto(url(org.chat(id)))
      // A conversation mounting after the archive reads a chat that is gone; open it first.
      await expect(page.getByText(`Here is what I found about ${title}.`)).toBeVisible()
      await openRailChatMenu(page, title)
      await menuEntry(page, 'Archive').click()
      await dialog(page, `Archive ${title}`)
        .getByRole('button', { name: 'Archive', exact: true })
        .click()
      await expect(page).toHaveURL((address) => address.pathname === org.home)
      await expect(railLink(page, title)).toHaveCount(0)
    })
  })

  section('2 Sidebar: footer')
  await check('account chip and menu: Settings and Sign out', async () => {
    await onHome(MEMBER, async ({ page }) => {
      const chip = accountChip(page, MEMBER.name)
      await expect(chip).toContainText(MEMBER.name)
      await expect(chip).toHaveAttribute('aria-haspopup', 'dialog')
      const menu = await openMenu(chip, dialog(page, 'Account menu'))
      await expect(menu.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
      await menu.getByRole('button', { name: 'Settings', exact: true }).click()
      await expect(page).toHaveURL(url(org.settings))
      await expect(page.getByLabel('Settings location')).toContainText('Preferences')
    })
  })
  await check('sign out ends the session', () =>
    withRestore(
      () => sql`insert into session (id, token, user_id, active_organization_id, expires_at, created_at, updated_at)
      values (${`org-redesign-session-row-${CONNECTED.key}`}, ${CONNECTED.sessionToken}, ${CONNECTED.userId}, ${ORGANIZATION_ID}, now() + interval '1 day', now(), now())
      on conflict (id) do nothing`,
      () =>
        onHome(CONNECTED, async ({ page }) => {
          await accountChip(page, CONNECTED.name).click()
          await dialog(page, 'Account menu')
            .getByRole('button', { name: 'Sign out', exact: true })
            .click()
          await expect(page).toHaveURL(
            (address) => address.pathname === '/login' || address.pathname === '/',
            { timeout: 30_000 }
          )
        })
    )
  )
  await check('Help menu: Documentation opens the docs in a new tab', async () => {
    await withSession(MEMBER, async ({ page, context }) => {
      await context.route(/docs\.sim\.ai/, (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: 'stand-in' })
      )
      await page.goto(url(org.home))
      await helpMenu(page)
      const docs = context.waitForEvent('page')
      await menuEntry(page, 'Documentation').click()
      const opened = await docs
      await expect(opened).toHaveURL(/^https:\/\/docs\.sim\.ai/)
      await opened.close()
    })
  })
  await check('Help menu: the macOS app is offered on a Mac browser only', async () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
    const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
    for (const [userAgent, offered] of [
      [mac, 1],
      [windows, 0],
    ] as const) {
      await withSession(MEMBER, async ({ page }) => {
        await page.addInitScript((agent) => {
          Object.defineProperty(navigator, 'userAgent', { get: () => agent })
        }, userAgent)
        await page.goto(url(org.home))
        await helpMenu(page)
        await expect(menuEntry(page, 'Documentation')).toBeVisible()
        await expect(menuEntry(page, 'Download apps')).toHaveCount(offered)
        if (!offered) return
        await menuEntry(page, 'Download apps').click()
        await expect(menuEntry(page, 'Sim for macOS')).toBeVisible()
      })
    }
  })
  notProvable(
    'Help menu: desktop update row',
    'Needs the packaged desktop app with an update pending'
  )
}
