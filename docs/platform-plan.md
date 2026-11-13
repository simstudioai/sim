# Platform plan

How [platform-brief.md](platform-brief.md) turns into work, what is done, and what Emir decided after writing it. The brief says *what*; this file says *how* and *where it stands*. Brief references are line numbers in `platform-brief.md` (for example, "Sidebar, L103–250").

## Working rules

- **Branch:** `improvement/platform-canon`, cut from `improvement/platform-core-chat` at `57504589a4`. Commit in logical Conventional Commits; push only when Emir says. Merge Waleed's new commits in as we go: keep his logic, background jobs, APIs and hooks, and execute the brief over his UI.
- **Before each section:** re-read its brief lines, inventory how the code works today, then change it. Do not work from memory of the brief.
- **Tokens only:** no padding, gap, radius, color, fade, motion or icon is defined inside a component unless the brief names it. Everything resolves to a token in the [registry](#31-token-registry). Each token category has at most six members.
- **Delete what the brief does not name.** If a page has something the brief doesn't mention, delete it; ask Emir when unsure.
- **Loading is the empty state.** No skeletons, shimmer or loading copy anywhere.
- **Scope:** frontend and UI/UX. APIs, `lib/`, schema and hooks stay unless a brief item needs them. Out of scope for now: the workflow editor page, the table page and organization Settings.

## Decision log

| Date | Decision |
|---|---|
| 2026-11-12 | Rebuild on `improvement/platform-canon`; Waleed's UI may be deleted when it is in the way, his logic stays. |
| 2026-11-12 | `.agents/skills/` is the one home for skills (the cross-agent location); `.claude/skills/<name>` stays a generated link so Claude Code finds them. Cursor support removed. |
| 2026-11-12 | `.claude-plugin/`, `plugins/` and `server.json` stay: they publish Sim's MCP server to Claude Code and the MCP Registry, not contributor tooling. |
| 2026-11-12 | Enterprise covers all governance: SSO + SCIM, Audit Logs, Permission Controls, Data Retention, PII Redaction, Data Drains, Security Policies, Whitelabeling. That code moves into `ee/` directories under the Sim Enterprise License, unlocked by a signed offline license key; contact `ee@sim.ai`. Organizations, members, invites and basic roles stay Apache-2.0. |
| 2026-11-12 | The composer (user input) is an EMCN component, shared by Home and Chat. |
| 2026-11-12 | People: delete all of its UI and keep the logic; the page renders empty until Emir specs it. |
| 2026-11-12 | Licensing boundary: the admin side of each enterprise feature lives in `ee/`; recording audit events and evaluating permissions stay Apache-2.0, so open source runs without a key. Workspace forks are free; organization usage stays enterprise. |
| 2026-11-12 | Components are replaced in place: one Button, Menu and Dialog for the whole app with the brief's variants; out-of-scope pages (workflow editor, table page, org Settings) are codemodded onto them, and old components are deleted once unused. |
| 2026-11-12 | Sidebar: only Home is fixed. The scroll area runs from Connect to the bottom of Chats, above the fixed Settings and help footer. At rest the spacing matches the unscrolled layout and only the bottom fade shows; the top fade appears once scrolled. |
| 2026-11-12 | Sidebar menus hold exactly what the brief lists. Leave workspace, organization rename and logo, View invitations, Contact support and Join Slack lose their sidebar entry; their hooks and routes stay, so each can return on a Settings page. Chat removal is always "Archive" (it soft-deletes into Recently deleted), one chat at a time. |
| 2026-11-12 | `Button` keeps `disabledReason` (the shared tooltip on a disabled control) although the brief does not name it: the codemod had dropped it from 35 call sites, losing every explanation of why an action is unavailable. A row's `options` also open on right click. |
| 2026-11-12 | Desktop keeps every native capability. Only styling is aligned: one shared system, shifted for the traffic lights and for the desktop-only browser and terminal. Duplicate styling goes. |

## Phase 1 — Repo cleanup (brief L25–66)

### 1.1 Agent tooling (L25) — done
- Deleted `.cursor/` (24 generated rule copies) and the code that wrote it: `scripts/sync-skills.ts`, `.husky/pre-commit`, `scripts/check-guidance-refs.ts`, `scripts/ci-plan.ts`, `.gitignore`, `.github/CONTRIBUTING.md`, the README "Set up with Cursor" badge.
- Moved the Helm skill from `helm/sim/.claude/skills/sim-helm` to `.agents/skills/sim-helm`.
- `.claude/settings.local.json` is now ignored by the repo, not only by personal gitignores.
- `.husky`, `.github` and root config are all load-bearing (every workflow, script and filter resolves); nothing else to delete. `.turbo/` is an untracked local cache.
- Deleted untracked leftovers `packages/cli/` and `packages/ts-sdk/` (only caches), and 22 empty local folders.

### 1.2 `apps/sim` structure (L29, L45–51)
- Done: `apps/sim/platform/` folded into the app: `lib/` → `app/(product)/_lib/`, `shared/` → `app/(product)/_lib/shared/`, `fixtures/` → `app/(product)/_fixtures/`, `styles/` → `app/(product)/_styles/`, `checks/` → `scripts/platform-e2e/` (beside the other e2e suites), docs → `app/(product)/` and `_docs/`.
- Done: deleted `emails/` (static broadcast HTML; the transactional emails in `components/emails/` stay), `auth-migration/` snapshots, the unused shadcn `components.json`, two finished one-off repairs and the analysis harnesses in `scripts/`. `dist/` is a gitignored build output. `enrichments/` stays (L47).
- Kept on purpose: the September–October backfills and the GitLab token migration in `scripts/` (not provably run in production), the live test harnesses, and the November ops tools.
- Done: `.env.example` regrouped (required first, then services, sign-in, Sim Chat, models, email, storage, sandboxes, Search, enterprise, limits, flags), with the missing self-host variables added and Sim Cloud internals removed.

### 1.3 Landing (L29, L93) — done
- The landing repo's `reference/legacy/` archive was refreshed from sim `57504589a4` (380 files updated, 297 added; `verify-archive` passes) and five newer marketing redirects were added to its ledger. Both are local commits in `~/landing`.
- Sim no longer has `app/(landing)`, the content, assets, SEO routes, landing APIs, the SEO e2e suite or the IndexNow job. `/` serves the website's homepage to signed-out hosted visitors through `LANDING_INTERNAL_ORIGIN` (self-hosted `/` goes to sign-in), `/integrations` links redirect to the docs, and legal links point at `SIM_SITE_URL`.

### 1.4 Desktop (L27)
- Intended differences only: sidebar spacing for the traffic lights, plus the browser and terminal.
- Keep every native capability (computer use, executor, browser import, vault, Help search, tray). Only styling changes: one shared system, offset for the traffic lights and the desktop-only browser and terminal.
- Remove duplicate styling: the desktop-only `desktopBar` header styling in `platform-shell`, the second title-bar system (legacy classes and scripts beside the Platform `data-desktop-drag`), the duplicate update gate, the fixture-only mock browser, and the bundled renderers' cross-app import of `apps/sim/app/_styles/globals.css` (they move onto EMCN).

### 1.5 Next.js 16 practice (L31)
- Already on 16.4.5 with `proxy.ts`. Adopt: thin route folders with private `_components`; Server Components by default and `'use client'` on leaves; `server-only` on data modules; auth checked in every Server Function, not just `proxy.ts`.
- Cache Components (recommended in 16.4, default in 17) is a runtime migration across the app: plan it as its own step, not part of the UI rebuild.

### 1.6 Licensing, `ee`, Sim Chat key (L33–43, L99) — done
- Root `LICENSE`: "Portions of this software are licensed as follows": `ee/` directories under the Sim Enterprise License, everything else Apache-2.0, Sim Chat a separate hosted service.
- `apps/sim/ee/LICENSE` rewritten (dev and test free, production needs a key, patches allowed, no circumvention, `ee@sim.ai`); `apps/sim/ee/README.md` lists what the license unlocks and how to get and install a key. Have counsel review the texts and the company name ("Sim Studio, Inc." here, "Sim, Inc." in the CLA).
- License key: an Ed25519-signed offline token (`@sim/deployment-config/ee/license-key`), set as `SIM_LICENSE_KEY`, checked at load with a 14-day grace. Self-hosted, SSO, SCIM, audit logs, permission groups, retention and PII redaction, drains, session policies, whitelabeling and usage monitoring need it; their flags can only switch them off. Minted with `apps/sim/scripts/mint-license-key.ts`; the signing key is at `~/.cache/sim-local/license-signing-key.json` on Emir's machine (move it to Sim's secret manager), its public half in `license-public-keys.ts`.
- Code moved: `lib/audit-logs`, `lib/data-drains`, `lib/auth/sso` → `ee/<feature>/lib`; `ee/workspace-forking` → `lib/workspace-forking` and `components/workspace-forking`.
- Follow-ups: add a `SIM_CI_LICENSE_KEY` GitHub secret (a key minted for CI) before merging, or the self-hosted e2e groups that use permission groups lose them; build the Settings › Sim Chat page (today `sim.ai/selfhost/settings/chat-keys`) when organization Settings is rebuilt.
- README "Editions" table (Open source, Enterprise, Sim Chat) and the Sim Chat key instructions; docs pages updated.

### 1.7 Feature flags (L53–64)
- Keep a flag only for: access-gated features (Sim Search, Sim links), rollout safety across pods, or approval-pending integrations. Remove the rest once every user has an organization.

## Phase 2 — Guardrails (brief L3–23)

### 2.1 Instructions
- Best practice (Anthropic, agents.md, ETH and Vercel studies): a short root file (under 200 lines) of pointers and gotchas, area files loaded by path, and every "never" backed by a check. Agent-written context files hurt; human-written, minimal ones help.
- Target: root `AGENTS.md` real, `CLAUDE.md` = `@AGENTS.md` everywhere (today four different pairings, and eight nested `AGENTS.md` files Claude Code never loads). One frontend file governs product UI and EMCN; delete the overlapping copies (`platform/AGENTS.md`, `platform/docs/*`, `sim-platform-views`, `sim-styling`, `sim-ui-copy`, `sim-components`, the landing rules once landing is gone).

### 2.2 Skills
- One frontend skill (rename of `implement-platform`) with `paths:` so it loads when touching product UI or EMCN. Delete the three copied taste skills (`design-taste-frontend`, `emil-design-eng`, `make-interfaces-feel-better`, about 2,770 lines that contradict repo rules) and `emcn-legacy-design-review` / `add-settings-page` once their targets are gone.

### 2.3 Checks that block
- Types: EMCN props are closed (no `className` or `style`); close the holes (`render` prop merges `className`; `Icon` takes `className`; `FieldFrame` spreads div props).
- Product CSS may only reference registry tokens; raw colors, raw geometry, unknown tokens and literal motion fail (`check:platform-design` already has most rules; point them at the new registry).
- Run the frontend audits in `pre-push` and in the app's build, not only in CI, so violations fail locally. Every failure message names the rule and the file that defines it.

## Phase 3 — EMCN canon (brief L68–89 and every component the page sections name)

Packages: `emcn` (main), `emcn-docs`, `emcn-auth` (each independent, sharing ideas), `emcn-legacy` (old UI being migrated). `emcn-platform` folds into `emcn` or the product. Components wrap Base UI (`@base-ui/react` 1.9.0) where a primitive exists and take its exact name; everything else is from scratch. No `className`/`style`; required props over optional ones; the fewest variants that cover the brief.

### 3.1 Token registry
Lives in `packages/emcn/src/styles/system.css`, loaded last by `global.css` so it wins over the generated tokens. Values were measured from today's UI (sidebar padding 8px, section gap 24px, the dialog Emir approved: 16px padding, 2px title→description, 8px label→field, 12px between fields, 18px medium title). The default weight is now 450 everywhere. Next: move components and pages onto these names, then delete the generated and role tokens nothing reads (`tokens.css`, `component-roles.css`, `platform.css` roles) and make `check:platform-design` accept only registry tokens in product CSS.

The table below is the design intent; `system.css` is authoritative where they differ.

| Category | Token (proposed) | Emir's name | Used by (brief) |
|---|---|---|---|
| Padding | `--padding-sidebar` | sidebar-padding | sidebar on all sides (L107, L151), command palette surround (L155), chat header and composer bottom (L495), right panel (L503), panel tabs |
| Padding | `--padding-page-inline` / `--padding-page-block` | page-x / page-y padding | pages (L253–255), chat x (L495), app details (L405) |
| Padding | `--padding-dialog` | modal spacing | dialogs (L235) |
| Padding | `--padding-composer-inline` / `--padding-composer-block` | user input padding | composer (L301) |
| Gap | `--gap-item` | div-gap | items in a group, button rows, activity row ↔ Settings (L149, L159) |
| Gap | `--gap-heading` | section header spacing | header → first item; label → control (L229) |
| Gap | `--gap-text` | text gap | title → description (L231); one of these two matches the activity row's title → subtitle gap (L233) |
| Gap | `--gap-form` | form spacing | between fields (L237) |
| Gap | `--gap-section` | between-sections / section-gap | sidebar sections (L131, L149), page blocks and widgets (L269) |
| Text size | `--text-sm` / `--text-base` / `--text-lg` / `--text-xl` | sm / default / lg / xl | section headers / buttons / dialog title / page title, Sim logo, widget figure (L259–267) |
| Weight | `--font-weight-regular` / `--font-weight-medium` | default / medium | body, slightly heavier than today (L113) / headers (L225) |
| Color | `--text-default`, `--text-muted` | text, placeholder color | all text; placeholders, descriptions, "(optional)", section and menu headers, icons (L293) |
| Color | `--background-hover` | hover | menu items, buttons (L125) |
| Color | `--primary`, `--primary-hover`, `--primary-foreground` | primary | primary button (L243) |
| Color | `--destructive`, `--destructive-hover` (+ solid in dialogs) | destructive | destructive items and buttons (L123, L209, L475) |
| Color | `--accent`, `--accent-hover` | Sim blue / highlighted | unread dot (L192), accent button (L209), research/search label (L283), resize line (L648) |
| Radius | `--radius-control`, `--radius-full`, `--radius-logo`, `--radius-field`, `--radius-popup`, `--radius-dialog` | button / full / org / user input & switch | L145 (menus and dialogs implied) |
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
| `ToggleGroup` | ToggleGroup | L279–281, L527 | Emir's "switch" (Build / Research / Search); items may have icons |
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
- `variant`: `default` (quiet; hover paints `--color-hover`) · `outline` (shadow-border; never `full`, never in a dialog footer) · `primary` · `destructive` (red text, red-tint hover; solid red only in a dialog's primary slot) · `accent` (the blue twin of destructive).
- `size`: `sm` · `default` · `lg`. Icon and text sizes follow the size; callers never size icons.
- `width`: `wrap` (content width, fixed max) · `full` (fills the row; `default` only).
- `iconLeft` (an icon, a provider mark, or `sim` for the logo case), `iconRight`.
- `href` makes it a link; `selected` marks the current page; `disabled` shows only the not-allowed cursor (no opacity, except a disabled primary send or submit); `disabledReason` explains it in the shared tooltip.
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
