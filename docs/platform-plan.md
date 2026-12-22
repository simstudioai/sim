# Platform plan

How [platform-brief.md](platform-brief.md) turns into work, what is done, and what was decided after it was written. The brief says *what*; this file says *how* and *where it stands*. Brief references are line numbers in `platform-brief.md` (for example, "Sidebar, L103–250").

## Working rules

- **Existing logic stays:** keep the current logic, background jobs, APIs and hooks, and execute the brief over the UI.
- **Before each section:** re-read its brief lines, inventory how the code works today, then change it. Do not work from memory of the brief.
- **Tokens only:** no padding, gap, radius, color, fade, motion or icon is defined inside a component unless the brief names it. Everything resolves to a token in the [registry](#31-token-registry). Each token category has at most six members.
- **Delete what the brief does not name.** If a page has something the brief doesn't mention, delete it; ask the design owner when unsure.
- **Loading is the empty state.** No skeletons, shimmer or loading copy anywhere.
- **Scope:** frontend and UI/UX. APIs, `lib/`, schema and hooks stay unless a brief item needs them. Out of scope for now: the workflow editor page, the table page and organization Settings.

## Decision log

| Date | Decision |
|---|---|
| 2026-11-12 | Rebuild the UI over the existing code: old UI may be deleted when it is in the way, its logic stays. |
| 2026-11-12 | `.agents/skills/` is the one home for skills (the cross-agent location); `.claude/skills/<name>` stays a generated link so Claude Code finds them. Cursor support removed. |
| 2026-11-12 | `.claude-plugin/`, `plugins/` and `server.json` stay: they publish Sim's MCP server to Claude Code and the MCP Registry, not contributor tooling. |
| 2026-11-12 | Enterprise covers all governance: SSO + SCIM, Audit Logs, Permission Controls, Data Retention, PII Redaction, Data Drains, Security Policies, Whitelabeling. That code moves into `ee/` directories under the Sim Enterprise License, unlocked by a signed offline license key; contact `ee@sim.ai`. Organizations, members, invites and basic roles stay Apache-2.0. |
| 2026-11-12 | The composer (user input) is an EMCN component, shared by Home and Chat. |
| 2026-11-12 | People: delete all of its UI and keep the logic; the page renders empty until the design owner specs it. |
| 2026-11-12 | Licensing boundary: the admin side of each enterprise feature lives in `ee/`; recording audit events and evaluating permissions stay Apache-2.0, so open source runs without a key. Workspace forks are free; organization usage stays enterprise. |
| 2026-11-12 | Components are replaced in place: one Button, Menu and Dialog for the whole app with the brief's variants; out-of-scope pages (workflow editor, table page, org Settings) are codemodded onto them, and old components are deleted once unused. |
| 2026-11-12 | Sidebar: only Home is fixed. The scroll area runs from Connect to the bottom of Chats, above the fixed Settings and help footer. At rest the spacing matches the unscrolled layout and only the bottom fade shows; the top fade appears once scrolled. |
| 2026-11-12 | Sidebar menus hold exactly what the brief lists. Leave workspace, organization rename and logo, View invitations, Contact support and Join Slack lose their sidebar entry; their hooks and routes stay, so each can return on a Settings page. Chat removal is always "Archive" (it soft-deletes into Recently deleted), one chat at a time. |
| 2026-11-12 | `Button` keeps `disabledReason` (the shared tooltip on a disabled control) although the brief does not name it: the codemod had dropped it from 35 call sites, losing every explanation of why an action is unavailable. A row's `options` also open on right click. |
| 2026-11-12 | Desktop keeps every native capability. Only styling is aligned: one shared system, shifted for the traffic lights and for the desktop-only browser and terminal. Duplicate styling goes. |
| 2026-12-17 | Type and icon ink set against the design owner's reference app at equal pixel density. Text ink is near-solid (`#191919` on the page, `#f0f0f0` in dark); regular weight is 400, which in Geist has the same stem-to-em ratio as the reference's regular, and with the darker ink it reads heavier than 425 did (L113). Icons draw 1px lines in the muted ink (L293), held solid. At 1px the icon stroke equals the border stroke, so `--stroke-icon` folds into `--stroke-border`. Muted text stays at `#767676`, the lightest gray that keeps 4.5:1 on white, a step darker than the reference's. |
| 2026-12-17 | Notifications carry no icon: a card is its text, the quiet dismiss on the title's line, and its action (Undo, Retry) in a row under the text, so long text keeps the card's full width. The tray's toggle reads the count, `1 notification` or `3 notifications`, with no bell, and also heads a collapsed stack of more than one in place of the old View all mark. This replaces Paper's mark and right-hand action column. |
| 2026-12-17 | A Menu group can open on one muted `Loading…` line (`loading: true`) until the rows it reads on opening arrive: no animation, one row tall (SIM-1580). Home's Calendar ··· uses it for Change calendar: each account's calendars, the shown one checked, a pick held per browser like Hide. |
| 2026-12-17 | Home's Email and Calendar connect offer the viewer's own saved accounts on the same sign-in (any Google service for Gmail and Google Calendar, any Microsoft one for Outlook) as a menu of emails plus Use another account. Picking one starts the normal OAuth with that email as the provider's `login_hint` and without its account chooser; no token is copied, and workspace credentials are never offered (SIM-1580). With none saved, the plain buttons stay. |
| 2026-12-17 | A details page's subject buttons (Delete, Edit, Save, Invite on the credential, MCP, skill, app, file and person pages) are quiet buttons `--gap-item` apart, exactly as the tabs under them, so the two rows read as one style (the design owner's pick of three, after outlined buttons at `--gap-icon` looked uneven beside a quiet Delete). Tabs keep `--gap-item` (the tabs at `--gap-icon` were tried and reverted the same day). A control bar's actions, a table's toolbar and its selection actions follow the same rule: quiet buttons and menus `--gap-item` apart, as the tabs above them, the page's main action last and quiet too (the design owner's later call the same day, after the outlined Invite beside the quiet selection actions looked uneven). One EMCN recipe holds the row (`button/button-row.shared.module.css`, composed by the tabs, a subject row, the toolbar and the selection), and one the toolbar's search width and actions (`data-display/toolbar.shared.module.css`, composed by `DataTable` and the control bar, which moved into `@sim/emcn-platform` to import it). A dialog's Cancel and confirm, a date picker's Clear and Apply and a save bar sit `--gap-icon` apart. A page search is one width, `--size-menu`, in every control bar and table toolbar: it never stretches with the page, and the actions wrap first (inside a dialog, panel or menu it fills its place). Icon buttons in a toolbar (chat message actions, the composer, the sidebar) keep `--gap-item`. |
| 2026-12-17 | Home's Sim logotype stands a hairline past the greeting's capitals on each side, 2px taller in all: the cap height of the xl type plus `2 * --stroke-border` (`1cap` at `--text-xl`), so the mark reads just above the header's size rather than the 24px font box or the 30px switch beside it, and it centers on that switch (L265). |
| 2026-12-17 | Connect's MCPs tab is laid out as Apps, with no filter: Connected (the workspace's own servers, joining once there is one) above Available (vendor-hosted servers it has not added). The hosted servers are one registry, `apps/sim/lib/mcp/hosted-servers.ts`, which reuses Search's managed connectors and adds Linear, GitHub, Asana, Sentry and Stripe at their documented addresses; the extras stay out of `MANAGED_MCP_CONNECTOR_IDS`, which drives Search's runtime. A hosted server's Connect fills in Connect MCP with its name and address and adds it through the existing create and sign-in flow; one-click connect with Sim's own OAuth clients is not built (SIM-1583). Servers Search manages never count as the workspace's. |
| 2026-12-17 | A quiet search (a control bar's, a table toolbar's) reacts only over its icon and its text: the blank slot beside the placeholder takes no hover or click, the icon focuses the field, and focus still draws the underline across the whole slot. The field keeps its length. The dialog close X (`I105`) is drawn to span its icon box as the other interface glyphs do, so its space matches the sidebar's icon buttons (SIM-1563). |
| 2026-12-17 | Recently deleted leaves workspace Settings and becomes tabs in organization Settings' Recently deleted (the design owner: "It should be in org settings as a tab"): Chats first, then All, Tables, Files, Knowledge bases, Workflows and Folders. The workspace tabs list one workspace at a time, since the list API is per workspace: a Workspace filter in the control bar picks it from the workspaces the viewer can open (`?workspace=`), defaulting to the one they opened last, and Restore shows only where they can write there. The filter's All keeps the workspace shown until a list across workspaces exists. `/workspace/[id]/settings/recently-deleted` redirects permanently to the section on that workspace and its tab, All by default, and Copilot's workspace Recently deleted link opens it there too. |
| 2026-12-17 | Settings put every commit action top right in the page's header or the sub-view's `DetailHeader`: Save and Discard (`SettingsSaveBar`), Delete, Create {noun} and Add {noun}, quiet buttons `--gap-item` apart, never under the fields, in a closing "Manage" section, in an empty state or as a "New x" row (the design owner: "saves are on the pages for some of these instead of in the top right"). A form rendered below the header places its buttons there through `SettingsHeaderActions`, and a submit outside its form calls `requestSubmit()` so validation still runs. A settings row's block padding is `--padding-dialog`. |
| 2026-12-17 | BYOK is workspace keys only: the workspace/organization switch is gone (the design owner: "It should always just be workspace"). Organization keys keep their API and still show in a workspace as inherited. BYOK's tab icon is the key, and a workflow's Lock action the lock glyph. |
| 2026-12-17 | `FileField`'s image tile shows the upload glyph or the chosen image and keeps its words for assistive technology, so they never wrap inside the square, as Paper's LogoUpload does; the custom block's field is labelled Icon. |
| 2026-12-17 | `DateRangePicker` opens with Cancel at the start of its footer, Clear and Apply at its end, and a time field (every EMCN `Input` of type time) draws no native clock, so the time itself has the room. |
| 2026-12-17 | Logs has no CSV export, in its toolbar or in search (the design owner: "Delete export in logs"); `/api/logs/export` stays for the API. A run's trigger shows a mark that names how it started: a cursor for Manual, the letters for API, a clock for Schedule and the webhook mark for Webhook, each an EMCN glyph. |
| 2026-12-17 | `EmptyState` has no inset of its own: its text sits on the edge of what holds it, and a gated settings page reads one muted line with Upgrade to Max top right in the header (the design owner: "There can be no floating text with padding anywhere"). |
| 2026-12-17 | Logs has no run snapshot (the design owner: "Delete logs open snapshot everywhere. Delete that snapshot component as well and that logs page for snapshots"): Open snapshot is gone from a run's row menu and its details, and the `workflows/runs/[executionId]` page, `run-snapshot` and `snapshot-block` with it, along with the client hooks only they read. The execution-snapshot API stays for the logs tool |
| 2026-12-18 | The user input's first line is inset from its top as a button's label is in its button, half a control's spare height, so the draft sits as far from the top as the toolbar's glyphs do from the bottom (the design owner: "The top padding on user input"). |
| 2026-12-18 | Settings lists of records (requests, keys, servers, tools, forks, providers, deleted items, identity providers) are Connect's sections: a `Section` of `ActivityRow`s on the page's text edge, with no card; switches, selects and fields keep the settings card (the design owner: "align styling and ideas more with connect pages"). |
| 2026-12-18 | The fork checkbox tree sets every row one control tall: a group's chevron, the checkbox and its label, then the group's chosen count; children indent one checkbox in, so each sits under its group's label (the design owner: "checkbox tree component sucks"). |
| 2026-12-18 | A chat is set as a chat app's is (the design owner: "the chat messages are not left/right aligned", "the spacing x doesnt align in the chat with the space in the panel"). The thread and the composer share one centered column at `--size-reading`, so messages, code blocks, tool payloads and the composer keep the same two edges; the pane is padded `--padding-control` as the panel is and the column sits a control's padding further in, so a narrow chat's text lines up with the panel's tabs. The title moves to the header's start, on the sidebar's label line, clearing the shell's floating controls when the sidebar is collapsed. The composer ends `--gap-section` above the window, the first turn starts `--gap-block` under the header, and a message's buttons sit `--gap-icon` under its text. The run header ("Worked for …") is the same collapsible activity header as its tool calls, and so are a call's Input and Response, each box copying from its top-right corner as a code block does (SIM-1710). This replaces L495's page padding for the chat and its composer on the sidebar's bottom padding. |
| 2026-12-18 | The chat panel's + adds a tab beside the open ones: the first New tab, shown only while nothing else is open, becomes a tab of its own instead of being replaced, and closing the last tab closes the panel. A New tab carries no glyph: a tab shows one only once it holds something, its resource's type (the design owner: the + "makes no sense left of new tab"). Its page is a start page as Codex's is (the design owner, of three mock-ups: "I actually like this one b but workspace on the left side … aligned with sim styling for EMCN components … like the activity div"): one column in the chat's measure (`--size-reading`, inset `--padding-control` in a narrow tab, centered in an expanded one, as the thread is), starting a fifth of the way down the tab so typing never moves it. A search across every workspace's tables, files, knowledge bases, workflows and logs leads (Search resources…; on desktop Search or enter a URL…, which opens an address or a web search as a browser tab, so a new tab holds no browser bar until it holds a page). A block gap below, a workspace's line: the workspace picked on the left (`Menu` with `options`), its settings on the right; under it its Workflows, Tables, Files and Logs as `ActivityRow`s two abreast, each under its latest item's name; Terminal (desktop) as one row across; then Recents. Typing turns the page into the matches by kind, each under its workspace; Enter opens an address, else the first match, and what the search opens replaces the New tab, as a browser's new tab gives way to its page. Each New tab searches on its own. A workspace's page opens under Back in the same column. Three earlier versions were rejected the same day: a list centered in the tab, a top-aligned sidebar copy, and a workspace search over unmarked workspace rows. A tab's x draws the options button's small glyph, since both are nested controls (SIM-1710). |
| 2026-12-18 | A small section header's icon actions (the sidebar's sort and +) sit `--gap-item` apart, as the sidebar's search and collapse do; labelled actions in a default header keep `--gap-icon` (the design owner: "sort and + … needed to be matching styling with the search and close sidebar gap", SIM-1585). |
| 2026-12-21 | Every way back reads Back (the design owner: "The way back in a Settings sub-view reads as the parent page's name, like "Custom tools". Change it to "Back""): `DetailHeader` renders the page frame's `DirectoryBack`, its arrow and size included, so a Settings sub-view's Back matches a details page's, and no caller names the parent |
| 2026-12-21 | Requests leads with its policy (the design owner, on the recommendation to move it: "You already have suggestions so just do them"): Allow requests sits above the list it governs, and the list waits for the policy's read so nothing moves when it lands |
| 2026-12-21 | Command K leads with the sidebar's destinations, Home first, then This page, Workspaces and Chats, and ends on Settings; its field keeps the search glyph in Tab's search mode (the design owner: "the home should always be at the top of the command k", "ensure settings is on the bottom", "make it just search same as it was before the tab swap") |
| 2026-12-21 | The composer's + menu lists each workspace's resources (the design owner: "instead of just linking the workspace it has to be resources in the workspace so headers for resource groups if it exists like tables, files, etc. and it should match top down as left to right on the UI of the workspace"): a workspace row opens on its Workflows, Tables, Files, Knowledge bases and Logs, each under its tab's name in tab order, a kind it has none of shows no header, and the row reads them as it opens, through the Menu group's one `Loading…` line |
| 2026-12-21 | A page-level state centers in the shell's pane on every page (the design owner: "needs to be vertically centered on every single page", with Try again left-aligned as it is): the pane is a size container, `shell-pane`, and the shared view behind every product `error.tsx` and `not-found.tsx` fills it, so Home's and Connect's scrolling slot centers it as the workspace and bare slots already did. A state rendered inside the shell, like the organization layout's unavailable state, is never `fullPage` |
| 2026-12-21 | The table's side panel joins the rails (the design owner: "make it aligned with the bar that other pages use or at the very least the same primitives", then "The header seems huge and the x seems super big … the padding y seems super small", and "can we build a shared drawer in EMCN that we import here we'll probably end up using it in other places"): the panel is EMCN's `SidePanel` (`@sim/emcn/side-panel`), named for what it is because Base UI's Drawer is a portaled swipe sheet that would cover the grid and close on the grid's Escape. It docks beside the content at the Logs rail widths (`rail` at `--width-lg`, `inspector` at the Logs inspector's share) and widens from its edge, whose `PanelResizer` moves to `@sim/emcn/layout/panel-resizer` for the sidebar and the rails too; it heads as a section header does, muted body text with a small Close, takes `DirectoryBack` in its `back` slot, and pads `--padding-dialog` all round with a dialog's footer. The table's panel folders leave `REGISTRY_EXEMPT_PAGES`, so every value in them is a registry token |
| 2026-12-21 | What a workspace list opens is two lines and then the record (the design owner: "one line for breadcrumbs then one for the line we have here underneath"): `Breadcrumbs` at the regular button size take Back's line, the control bar sits under them with the search on its left, there is no title, and only the record itself scrolls |
| 2026-12-21 | Every row menu runs least to most destructive in the sidebar's order (L179–195, L588), with one glyph per command: copy for Copy link, the trash for Delete, the box for Archive alone (L123). The sidebar's menus drop Copy link (the design owner: "doesnt make sense to have in the menu anywhere"); the workspace pages keep it |
| 2026-12-21 | A dialog's description wraps to as many lines as it needs, in every dialog (the design owner: "It shouldnt be constrained to one line"); its title keeps one line (L491) |
| 2026-12-21 | A file whose save is paused says so in one notification, never a banner in the page (the design owner: "only in notifications should it be there not on the page itself"): Download draft, then Discard draft, which confirms first. Dismissing it keeps the draft and the pause; the file's "…" menu carries the same two rows until the conflict settles, and saving by hand raises the notice again. A notification may carry one lesser action before its own. The file viewer holds no `InlineNotice` (`alert-owner`): losing live editing is a notification, and Edit source is a button in the control bar |
| 2026-12-21 | An open file is as immersive as a table (the design owner: "the files are current not immersive and they need to be a bit nicer and cohesive with the platform. Take a look at tables"): it sits flush with one scroller and space after its end, and no preview draws a second line of controls. Pages, zoom and a workbook's sheets move to the left of the page's control bar, at the size and gap of a table's Filter and Sort |
| 2026-12-21 | Markdown gets a visible way in (the design owner: "custom buttons to do the things that are only visible once the user hits / … add that in the top right and its a menu dropdown"): Insert, in the control bar, lists every `/` command with its glyph and adds the block after the one holding the caret, so nothing written changes kind. A code block's Wrap toggle becomes a checked Wrap text row in the block's "…" menu, beside Delete |
| 2026-12-21 | Every file is as wide as the page (the design owner: "zoomed in so that the width lines up with the x margin", then of Markdown "Let's make it x-width aligned please. I don't like this constrained width on any file like this please"): Markdown leaves the reading column, and a document's 100% is the page's column, so a page or slide ends on the page's margins whatever size it was made at. Pages stay on the plain page, with the popup's corner and the outline shadow |
| 2026-12-21 | A file's bar moves through the file on its left (the design owner: "pagination or selecting pages, etc. potentially as options in the control bar on the left side"): the view or sheet, Find, Contents, pages and zoom. Find covers Markdown, code, PDF and Word through the platform's one find bar |
| 2026-12-21 | A file has no "…" and no line over it (the design owner: "remove the ... and just add it to the regular options or in the top right just like delete, rename, invite", "Then on the right underneath will be insert, download, and access", and "Let's remove that and just have the fade please on top/bottom"): the commands on the file itself, Copy link, Rename, Invite and Delete, are buttons at the end of the trail's line, as a Connect details page's subject keeps its own; the bar under it keeps what is about the open document. A paused save's two actions join that bar while it lasts. The viewers take the shared scroll fade |
| 2026-12-21 | Menus run quietest first and buttons carry icons (the design owner: "why is rename at the top then copy shouldnt it be flipped", "all buttons should have icons i dont like how some dont and others do"): copies and links lead, Rename and Edit follow, the destructive row stays last after its separator. This replaces the sidebar's order (L179–195) in every row menu. A labelled button in a bar, header, toolbar or row leads with its command's glyph; a prompt's answers and a button showing a name or value go without |
| 2026-12-21 | Buttons run as menus do, quietest on the left and the most notable or most destructive on the right (the design owner: "Most destructive or most notable action on the right and then things on the left of it"). This replaces the left-to-right order of L453, L465 and L586, in control bars, details headers, row buttons and selection commands |
| 2026-12-22 | An open file's commands are Rename, Share and Delete (the design owner: "delete copy link on the file please" and "instead of invite make it share and ensure its the correct icon for files"): Copy link stays in the file's row menu in Files. Share has a glyph of its own, `share`, wherever it is a command (a file, a secret, a meeting); `invite` stays for Invite |
| 2026-12-22 | A CSV opens as its table only (the design owner: "Likely just keep preview and delete the button on the left side"): no Edit, Split or View menu. Import as a table is how its rows are edited |
| 2026-12-22 | A workspace page loads in the layout it ends in (the design owner: "the skeleton is broken on these workspace pages … it doesn't adhere to the after-loaded layout"): an open folder no longer starts as the tab's frame, an opened record has its trail and control bar from the first paint, and a record's crumbs arrive in one step. Loading still paints no placeholder |

## Phase 1 — Repo cleanup (brief L25–66)

### 1.1 Agent tooling (L25) — done
- Deleted `.cursor/` (24 generated rule copies) and the Cursor output of the code that wrote it (`scripts/sync-skills.ts`, `.husky/pre-commit`, `scripts/check-guidance-refs.ts`, `scripts/ci-plan.ts`, `.gitignore`, `.github/CONTRIBUTING.md`), and the README "Set up with Cursor" badge.
- Moved the Helm skill out of the Helm chart's folder into `.agents/skills/sim-helm`.
- Personal Claude Code settings (settings.local.json) are now ignored by the repo, not only by personal gitignores.
- `.husky`, `.github` and root config are all load-bearing (every workflow, script and filter resolves); nothing else to delete. `.turbo/` is an untracked local cache.
- Deleted two untracked package folders that held only caches (cli and ts-sdk), and 22 empty local folders.

### 1.2 `apps/sim` structure (L29, L45–51)
- Done: the Platform's own folder in `apps/sim` folded into the app: `lib/` → `app/(product)/_lib/`, `shared/` → `app/(product)/_lib/shared/`, `fixtures/` → `app/(product)/_fixtures/`, `styles/` → `app/(product)/_styles/`, `checks/` → `apps/sim/scripts/platform-e2e/` (beside the other e2e suites), docs → `app/(product)/` and `_docs/`.
- Done: deleted `emails/` (static broadcast HTML; the transactional emails in `components/emails/` stay), `auth-migration/` snapshots, the unused shadcn components config, two finished one-off repairs and the analysis harnesses in `scripts/`. `dist/` is a gitignored build output. `enrichments/` stays (L47).
- Kept on purpose: the September–October backfills and the GitLab token migration in `scripts/` (not provably run in production), the live test harnesses, and the November ops tools.
- Done: `.env.example` regrouped (required first, then services, sign-in, Sim Chat, models, email, storage, sandboxes, Search, enterprise, limits, flags), with the missing self-host variables added and Sim Cloud internals removed.

### 1.3 Landing (L29, L93) — done
- The landing repo's legacy reference archive was refreshed from sim `57504589a4` (380 files updated, 297 added; `verify-archive` passes) and five newer marketing redirects were added to its ledger. Both live in the landing repository.
- Sim no longer has the landing route group, the content, assets, SEO routes, landing APIs, the SEO e2e suite or the IndexNow job. `/` serves the website's homepage to signed-out hosted visitors through `LANDING_INTERNAL_ORIGIN` (self-hosted `/` goes to sign-in), `/integrations` links redirect to the docs, and legal links point at `SIM_SITE_URL`.

### 1.4 Desktop (L27)
- Intended differences only: sidebar spacing for the traffic lights, plus the browser and terminal.
- Keep every native capability (computer use, executor, browser import, vault, Help search, tray). Only styling changes: one shared system, offset for the traffic lights and the desktop-only browser and terminal.
- Remove duplicate styling: the desktop-only `desktopBar` header styling in `platform-shell`, the second title-bar system (legacy classes and scripts beside the Platform `data-desktop-drag`), the duplicate update gate, the fixture-only mock browser, and the bundled renderers' cross-app import of `apps/sim/app/_styles/globals.css` (they move onto EMCN).

### 1.5 Next.js 16 practice (L31)
- Already on 16.4.5 with `proxy.ts`. Adopt: thin route folders with private `_components`; Server Components by default and `'use client'` on leaves; `server-only` on data modules; auth checked in every Server Function, not just `proxy.ts`.
- Cache Components (recommended in 16.4, default in 17) is a runtime migration across the app: plan it as its own step, not part of the UI rebuild.

### 1.6 Licensing, `ee`, Sim Chat key (L33–43, L99) — done
- Root `LICENSE`: "Portions of this software are licensed as follows": `ee/` directories under the Sim Enterprise License, everything else Apache-2.0, Sim Chat a separate hosted service.
- `apps/sim/ee/LICENSE` rewritten (dev and test free, production needs a key, patches allowed, no circumvention, `ee@sim.ai`); `apps/sim/ee/README.md` lists what the license unlocks and how to get and install a key.
- License key: an Ed25519-signed offline token (`@sim/deployment-config/ee/license-key`), set as `SIM_LICENSE_KEY`, checked at load with a 14-day grace. Self-hosted, SSO, SCIM, audit logs, permission groups, retention and PII redaction, drains, session policies and usage monitoring need it; their flags can only switch them off. Minted with `apps/sim/scripts/mint-license-key.ts`; the private signing key is kept out of the repo in a secret manager, and its public half is in `license-public-keys.ts`.
- Code moved: audit logs, data drains and SSO into `ee/<feature>/lib`; workspace forking out of `ee/` into `lib/workspace-forking` and `components/workspace-forking`.
- Follow-ups: add a `SIM_CI_LICENSE_KEY` GitHub secret (a key minted for CI) before merging, or the self-hosted e2e groups that use permission groups lose them; Sim Chat keys now live in organization Settings › Sim Chat; the old self-hosted settings URL redirects there.
- README "Editions" table (Open source, Enterprise, Sim Chat) and the Sim Chat key instructions; docs pages updated.

### 1.7 Feature flags (L53–64)
- Keep a flag only for: access-gated features (Sim Search, Sim links), rollout safety across pods, or approval-pending integrations. Remove the rest once every user has an organization.

## Phase 2 — Guardrails (brief L3–23)

### 2.1 Instructions
- Best practice (Anthropic, agents.md, ETH and Vercel studies): a short root file (under 200 lines) of pointers and gotchas, area files loaded by path, and every "never" backed by a check. Agent-written context files hurt; human-written, minimal ones help.
- Target: root `AGENTS.md` real, `CLAUDE.md` = `@AGENTS.md` everywhere (today four different pairings, and eight nested `AGENTS.md` files Claude Code never loads). One frontend file governs product UI and EMCN; delete the overlapping copies (the old platform folder's `AGENTS.md` and docs, `sim-platform-views`, `sim-styling`, `sim-ui-copy`, `sim-components`, the landing rules once landing is gone).

### 2.2 Skills
- One frontend skill (rename of `implement-platform`) with `paths:` so it loads when touching product UI or EMCN. Delete the three copied taste skills (`design-taste-frontend`, `emil-design-eng`, `make-interfaces-feel-better`, about 2,770 lines that contradict repo rules) and `emcn-legacy-design-review` / `add-settings-page` once their targets are gone.

### 2.3 Checks that block
- Types: EMCN props are closed (no `className` or `style`); close the holes (`render` prop merges `className`; `Icon` takes `className`; `FieldFrame` spreads div props).
- Product CSS may only reference registry tokens; raw colors, raw geometry, unknown tokens and literal motion fail (`check:platform-design` already has most rules; point them at the new registry).
- Run the frontend audits in `pre-push` and in the app's build, not only in CI, so violations fail locally. Every failure message names the rule and the file that defines it.

## Phase 3 — EMCN canon (brief L68–89 and every component the page sections name)

Packages: `emcn` (main), `emcn-docs`, `emcn-auth` (each independent, sharing ideas), `emcn-legacy` (old UI being migrated). `emcn-platform` folds into `emcn` or the product. Components wrap Base UI (`@base-ui/react` 1.9.0) where a primitive exists and take its exact name; everything else is from scratch. No `className`/`style`; required props over optional ones; the fewest variants that cover the brief.

### 3.1 Token registry
Lives in `packages/emcn/src/styles/system.css`, loaded last by `global.css` so it wins over the generated tokens. Values were measured from today's UI (sidebar padding 8px, section gap 24px, the approved dialog: 16px padding, 2px title→description, 8px label→field, 12px between fields, 18px medium title). The default weight is now 450 everywhere. Next: move components and pages onto these names, then delete the generated and role tokens nothing reads (`tokens.css`, `component-roles.css`, `platform.css` roles) and make `check:platform-design` accept only registry tokens in product CSS.

The table below is the design intent; `system.css` is authoritative where they differ.

| Category | Token (proposed) | Brief's name | Used by (brief) |
|---|---|---|---|
| Padding | `--padding-control` | sidebar-padding | sidebar on all sides (L107, L151), command palette surround (L155), chat header and composer bottom (L495), right panel (L503), panel tabs |
| Padding | `--padding-page-inline` / `--padding-page-block` | page-x / page-y padding | pages (L253–255), chat x (L495), app details (L405) |
| Padding | `--padding-dialog` | modal spacing | dialogs (L235) |
| Padding | `--padding-composer-inline` / `--padding-composer-block` | user input padding | composer (L301) |
| Gap | `--gap-item` | div-gap | items in a group, icon-button toolbars, activity row ↔ Settings (L149, L159); labelled buttons side by side take `--gap-icon` (2026-12-17) |
| Gap | `--gap-icon` | section header spacing | header → first item; label → control (L229) |
| Gap | `--gap-item` | text gap | title → description (L231); one of these two matches the activity row's title → subtitle gap (L233) |
| Gap | `--gap-form` | form spacing | between fields (L237) |
| Gap | `--gap-section` | between-sections / section-gap | sidebar sections (L131, L149), page blocks and widgets (L269) |
| Text size | `--text-sm` / `--text-base` / `--text-lg` / `--text-xl` | sm / default / lg / xl | section headers / buttons / dialog title / page title, Sim logo, widget figure (L259–267) |
| Weight | `--font-weight-regular` / `--font-weight-medium` | default / medium | body, 400 under a near-solid ink (L113, decision of 2026-12-17) / headers (L225) |
| Color | `--text-default`, `--text-muted` | text, placeholder color | all text; placeholders, descriptions, "(optional)", section and menu headers, icons (L293) |
| Color | `--background-hover` | hover | menu items, buttons (L125) |
| Color | `--primary`, `--primary-hover`, `--primary-foreground` | primary | primary button (L243) |
| Color | `--destructive`, `--destructive-hover` (+ solid in dialogs) | destructive | destructive items and buttons (L123, L209, L475) |
| Color | `--accent`, `--accent-hover` | Sim blue / highlighted | unread dot (L192), accent button (L209), research/search label (L283), resize line (L648) |
| Radius | `--radius-control`, `--radius-full`, `--radius-field`, `--radius-popup`, `--radius-dialog` | button / full / org / user input & switch | L145 (menus and dialogs implied) |
| Fade | `--fade-size` (one overflow fade for text and scroll areas) | overflow fade | text (L117), sidebar and every scroll area (L139, L165) |
| Motion | `--duration-fast`, `--duration-fade`, `--ease-standard` | — | hover color; resize line fade (L648) |
| Size | control heights `sm` / `default` / `lg`; icon `sm` / `default` | sm / default / lg | buttons and inputs (L137, L155–157) |

### 3.2 Components
| Component | Base UI | Brief | Notes |
|---|---|---|---|
| `Button` | Button | L121, L137, L143, L157, L195, L207–209, L249, L309–313, L531, L535 | variants `default` / `outline` (shadow-border) / `primary` / `destructive` / `accent`; sizes `sm` / `default` / `lg`; `iconLeft`, `iconRight`; `options` (menu behind "…"); indicator `pinned` / `loading` / `unread`; `onRemove` (icon becomes ×, or × at the end for panel tabs); `full` only for `default`; wrap has a fixed max width; round shape for composer buttons; Sim logo special case |
| `Menu`, `ContextMenu` | Menu, ContextMenu | L123–125, L199–203, L245, L271, L293–299 | groups with headers, items (icon + label), `destructive`, check mark only; optional search; one width; max height; glass surface |
| `Dialog` | Dialog | L211–249 | title (medium, lg), one-line description, close button, fields, footer primary / secondary / tertiary; no outline buttons in the footer |
| `Field`, `Form` | Field, Form | L223–241, L427–433 | label + "(optional)" + control; controls: email input, textarea, select, combobox, button, file, logo, toggle group, read-only with copy; auto-save or submit |
| `ToggleGroup` | ToggleGroup | L279–281, L527 | the brief's "switch" (Build / Research / Search); items may have icons |
| `Tabs` | Tabs | L365 | wrap buttons in a fading scroll area |
| `ScrollArea` | ScrollArea | L139, L165, L365 | the one fade; no arrows |
| `Tooltip` | Tooltip | L491 | line limit |
| `Input` (search) | Input | L373 | underline interaction |
| `Collapsible` | Collapsible | L137, L515–517 | section headers, tool calls |
| `Avatar` | Avatar | L145 | full radius |
| `Section` | — | L133–137, L169, L307–317, L381–389 | header (sm or base) + actions; collapsible or not; vertical, horizontal or two-column list; empty text; never "see more" |
| `ActivityRow` | — | L143, L347–351, L451–453 | icon + title + subtitle; selectable or not; right-side buttons (friendliest right) or text |
| `DataTable` | — | L459–471, L571–600 | control bar, select all, row actions, empty row, infinite scroll, single-select mode |
| `Widget`, `Chart`, `Calendar` | — | L319–345 | title (+icon), action, figure (xl), connect state |
| `Spinner` | — | L197 | one two-tone ring |
| `Icon` | — | L111, L295 | one icon set, one stroke |
| `Composer` | — | L275–305, L497 | EMCN (decided); exactly two lines tall; chips, @ and / menus, attachments row |

#### Button API (`@sim/emcn/button`)
One component replaces `Button`, `IconButton`, `Chip` and `ControlRow` (L121–127, L137, L143, L157, L195, L207–209, L249, L309–313, L531, L535):
- `children: string` (visible label) or `label: string` with an `iconLeft` (icon-only; the label is the accessible name).
- `variant`: `default` (quiet; hover paints `--color-subtle`) · `outline` (shadow-border; never `full`, never in a dialog footer) · `primary` · `destructive` (red text, red-tint hover; solid red only in a dialog's primary slot) · `accent` (the blue twin of destructive).
- `size`: `sm` · `default` · `lg`. Icon and text sizes follow the size; callers never size icons.
- `width`: `wrap` (content width, fixed max) · `full` (fills the row; `default` only).
- `iconLeft` (an icon, a provider mark, or `sim` for the logo case), `iconRight`.
- `href` makes it a link; `selected` marks the current page; `disabled` shows only the not-allowed cursor (no opacity, except a disabled primary send or submit, or the solid red confirm in its place); `disabledReason` explains it in the shared tooltip.
- `options`: menu entries; a "…" button replaces the right edge on hover and opens the shared menu, and a right click opens the same menu.
- `indicator`: `pinned` · `loading` · `unread` in the same slot; priority options-on-hover > loading/unread > pinned > none.
- `onRemove`: the left icon becomes a × on hover (recents, attachments); `removeAt: 'end'` keeps the × at the right edge, always visible (panel tabs).
- `shape: 'round'` for the composer's buttons.
- No `className`, `style` or `render`. Code-mapping from the old API: secondary → outline, quiet and muted → default, regular → default, compact and small and inline → sm, row → default, `icon` → `iconLeft`, `trailingIcon` → `iconRight`, `render={<Link href>}` → `href`.

Product (not EMCN): control bar (L367), organization menu (L143), chat messages and tool calls (L505–531), the chat panel (L533–559).

## Phase 4 — Pages (brief L101–653)
| Section | Brief | Status |
|---|---|---|
| Sidebar | L103–250 | done |
| Home | L251–352 | in progress: header, gaps, Recents, Widget (chart, email, calendar, connect), composer toolbar, menus and Get started removal done; Searches metric in progress; Research mode awaits a decision; the composer stays a product component until its EMCN move |
| Connect (renamed Integrations) | L353–492 | not started |
| Chat and panel | L493–560 | not started |
| Workspaces (Workflows, Tables, Files, Knowledge bases, Logs, Teammates, Settings; file, knowledge base and log details; resizable sidebar and panels) | L561–653 | not started |

## Open questions
- L279: what does Research do when sent? The backend has `agent` (Build), `assistant` (Search) and a flagged `plan` mode, and no research mode.
- L301: the button that looked like feedback was the composer's model, reasoning-effort, Fast and Plan menu. It is removed per the brief; confirm that is intended.
