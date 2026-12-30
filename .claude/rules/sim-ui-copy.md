---
description: UI copy conventions — what secondary copy may exist, and the wording of what stays
paths:
  - "apps/sim/**/*.tsx"
  - "packages/emcn/**/*.tsx"
---

# UI Copy

The label carries the meaning. Secondary copy (a description, hint, tooltip, placeholder, body) stays only when it tells the user something the label and context don't: a consequence, a format or bound, a security implication, hidden state, a disabled reason, legal text, or a step in an auth flow. If a heading needs a subtitle to be understood, fix the heading.

This file covers product surfaces. Marketing copy (docs, metadata, emails) follows `constitution.md`; block, tool and trigger field placeholders follow the `add-integration` skill.

## By kind of copy

| Kind | Rule | Example |
|---|---|---|
| Page description | None. A detail page's subtitle that is data (a member's email, a provider name, an owner and deletion date) is allowed | drop `Manage your API keys` |
| Section description | Only for a consequence, constraint, security implication or hidden state | keep `Inherited from your organization's policy` |
| Settings row description | Only when it informs: what an ambiguous toggle does, a consequence, a unit or bound, hidden state | drop `Set your display name` under Name |
| Field hint | Only a format, bound, security note or consequence | keep `Comma-separated. Max 50 domains` |
| Modal description | None, except a consequence, security note or live state: one line, no trailing period. An empty result inside a dialog is an `EmptyLine` | `Sync is running; you can close this window` |
| Delete confirm title | `Delete {name}` for one item, `Delete N {nouns}` for several (`deleteTitle` in `app/workspace/[workspaceId]/components/resource/selection-label.ts`); never `Delete selected` or `Delete <noun>` when the name is known. The name appears only here | `Delete Q3 pipeline`, `Delete 3 tables` |
| Confirm body | The consequence, or nothing, in the present tense (`is deleted`, never `will be deleted`), with no trailing period; never the title re-asked, and never the name again (it is in the title) | `It stops resolving in every workflow that uses it. This cannot be undone` |
| Placeholder | A search field reads `Search X…` (the one exception: the browser's address bar, an omnibox, reads `Search or enter a URL`); a picker with nothing chosen reads `Select X`, no article and never `Choose`; any other field holds only an example of a non-obvious format, never `Enter X` or the label again | `Select workflow`, `https://…`, `you@company.com`, `sk-…` |
| Tooltip | Only on an icon-only control, truncated text, or a disabled control's reason; never the visible label again. An icon-only `Button`/`Chip` shows its `aria-label` itself and a disabled one its `disabledReason`: never wrap one in a `Tooltip` that repeats it (left to review; `icon-only-label` only checks that the `aria-label` exists) | `aria-label='Close'` |
| Toast | Title only; a description only on an error or warning toast, for the failure detail or what to do next (a partial failure is a `toast.warning`: a title that reports `N of M` is only ever a `toast.warning`, `toast-shape`); info, success and default `toast({…})` toasts are title-only (`check:source-conventions` `toast-title-only`). An error toast's title is a fixed `Couldn't <verb> <noun>`, never a second sentence or the server's message; raise it with `toastError(title, error)` (`@/lib/api/client/error-toast`), which puts the server's detail in the description through `getUserFacingErrorMessage(error, '')`, so it shows only when there is one. A success toast reads `<Noun> <past participle>`, never verb-first or a sentence (`Account disconnected`, `3 rows copied`, not `Disconnected account` or `Sharing is now on`; `toast-shape` fails `is now`/`are now`, `has been`/`have been`, `was`/`were` and `is off`) | `Couldn't rename chat`, `Link copied` |
| Inline error | A `ChipModalError`, `FieldError`, a field's `error`, a failed item's reason or a toast description shows `getUserFacingErrorMessage(error, fallback)` (`@/lib/api/client/errors`): a 4xx body's message or an error the code raised on purpose, else the caller's fallback for a server fault, a dropped connection or a contract failure (`Couldn't <verb> <noun>` on its own, `''` under a `Couldn't …` title, `'Try again'` for a failed item's reason, so every failed item shows one: `report.pdf (Try again)`; a public page's ends in a period); a failed read is a `QueryLoadError`, never a `ResourceLoadError` rebuilt from one query's `refetch` and `isFetching`, read off the query or destructured from its hook (`hand-rolled-state`). Never `getErrorMessage(…)` or an `error.message` (`check:source-conventions` `user-facing-error`; the auth pages word their own). An `Error` client code throws is copy too, since `getUserFacingErrorMessage` shows its message as written: `Couldn't …` and no trailing period, never `Failed to …` (`client-error-copy`) | `Couldn't save description` |
| Banner, notice | Live state, a consequence or security only; an upgrade gate is a title and at most one line | |
| Card or row second line | Data only: an email, date, count, status, owner or URL, never prose about the item's type | `ada@example.com` |
| Blurb, marketing line, home caption | None | |
| Heading inside a page | Names what its group holds; never the page title again, nor a generic `Settings`, `General`, `Configuration` or `Manage` | `Instance`, `Browsing`, `Policy` |
| Auth subtitle | Only flow instructions, password rules and the legal line, written as sentences that end in a period (Paper's auth pages) | `We sent a verification code to you@example.com.` |
| Error or public page | Only the line needed to act; its description ends in a period, like an auth subtitle | |
| "Learn more" or docs link | Only when it is the sole route to required information | |
| Empty line | `No X yet`; a search or filter that matched nothing is `No matching X`. It is an `EmptyLine` (`MENU_STYLES.empty` in a menu), never a muted `<p>` or `<div>` (`hand-rolled-state`) | `No API keys yet` |

A shared component's description or hint slot is optional and reserves no space when empty.

## Wording

- **Sentence case** everywhere: titles, labels, buttons, menu items, nav entries (`Add override`, `Credential groups`). Proper nouns keep their capitals (`Google Drive`, `BYOK`, `Single sign-on`).
- **Failures** read `Couldn't <verb> <noun>` (`Couldn't save secrets`), never `Failed to`, `Could not` or `Unable to`, and with no article or determiner before the noun (`Couldn't load changelog`, never `Couldn't load the changelog`, `a`, `an`, `that`, `this` or `your`; the public pages, written as sentences, are not held to it). A fallback may add what to do next as a second sentence: `Couldn't load chats. Try again`. Product copy (not email templates) never says `successfully`, `Are you sure`, `Create new …` or `Add new …`, never ends in `!`, and a title is never a question. "Checked and review-only" below says which of these rules a check enforces.
- **Missing items** read `<Noun> not found` (a 404, or a read that found nothing) or `This <noun> is unavailable` (a refusal), never `no longer available` or `no longer exists`: in product copy, and in an `OrchestrationError`'s message anywhere in `apps/sim`, which every surface returns to the caller (`ui-copy`; layouts in `sim-styling.md` "Missing item").
- **Retry** is `Try again` on a page's load-failure notification, band and failed pagination (`QueryLoadError`, `ResourceLoadError`); `Retry` on the row of a menu, picker or command palette whose rows failed to load (the shared `DropdownMenuStatus`, `MenuRetryRow`, Combobox rows, the search palette); `Run again` for a domain re-run. A `Try again` or `Retry` control leads with `RefreshCw` (`action-icon`).
- **A way back** reads `Back`, visible label and aria-label alike, never `Back to X` or `Go back`. Leaving the app or the flow keeps its destination (`Back to Sim`, `Back to chat` in the extension, Auth's `Back to sign in`).
- **One-line copy** has no trailing period: empty lines, hints, tooltips, toasts, confirm bodies, banners, fallbacks and inline errors, even when they hold two sentences (`copy-period` reads all of these but toast titles, tooltips and `aria-label`s; a toast title's period is `ui-copy`'s). Auth and public page descriptions are the exception: they end in a period (`page-description-period`, on `AuthHeader`, `AuthStatusContent`, `DesktopHandoffShell`, `PublicFileAuthShell`, `ErrorShell` and the workspace picker's `WorkspaceStatusCard`). The public pages, whose copy is written as sentences and which `copy-period` does not read, are the modules under `app/` `(auth)`, `(interfaces)`, `f`, `invite`, `offers`, `desktop`, `oauth`, `oauth-error`, `cli`, `credential-groups`, `knowledge/github/setup`, `marketplace`, `unsubscribe`, `extension` and `access-requests`, the root `global-error.tsx` and `not-found.tsx`, and any module built from `@sim/auth-ui`.
- **Apostrophes** are straight (`'`), never `’`.
- **Ellipsis** is the one character `…`, never `...`: `Search tables…`, `Deleting…`, `Saving…` (`check:source-conventions` fails three dots).
- **Dates**: `Dec 22, 2026` (`formatDate`), or `Dec 22` within the current year (`formatDay`), both from `@sim/utils/formatting` like every formatter below; no ordinals. Usage reads `Last used Dec 22, 2026` or `Never used`. Times, day-times and `YYYY-MM-DD` calendar days (`formatTime`, `formatDayTime`, `formatWeekday`, `formatMonth`) are in `@/lib/core/utils/date-display`; where a zone is pinned (a schedule's, a calendar's, UTC in an email), pass it as `timeZone`, never a hand-built `Intl.DateTimeFormat`.
- **Relative times**: `formatRelativeTime`: `just now`, `5m ago`, `3h ago`, `1d ago`, then the date; a future time reads `in 5m`. Never weeks, months or years ago, and never another relative-time helper.
- **Durations**: `formatDuration`, two largest units: `42s`, `2m 42s`, `1h 5m`.
- **Money**: `formatDollars`: `$1,234.50`.
- **Counts**: `formatCount`: `1,234`. Compact `1.2k` only on chart axes. A counted noun is `countLabel(count, one, many?)` (`@/lib/core/utils/count-label`): `1 seat`, `1,204 seats`, `3 people`; never `n === 1 ? '' : 's'`, `file(s)` or a local `plural` helper (`count-label`). `check:source-conventions` `locale-format` fails `toLocale*String`, `Intl.DateTimeFormat` and `date-fns` in an app UI module, and in emcn and the extension and desktop windows a `toLocale*String()` with no locale, which formats in the host's.
- **Names**: `Home` (the first item in both sidebars), `Connect` (the organization page for a member's connected accounts; the title only: its search, empty, no-results and error lines call them integrations, as the workspace page does), `Organization settings`, `MCP connections` (servers the workspace calls), `Published MCP servers` (workflows Sim serves over MCP).
- **Create verbs**: the button or menu item that starts making something is `New X` (`New API key`); the create dialog's title is `Create X` and its submit `Create`. `Add X` only attaches something that exists elsewhere (`Add server`, `Add source`, `Add override`).
- **Action verbs**, one word per action: `Open` (in place), `Open in new tab` (only when it opens one), `Pin`/`Unpin`, `Rename`, `Share`, `Duplicate`, `Copy link`, `Copy ID`, `Export`, `Download`, `Move to`, `Delete`, `Add to chat`, `View X` (never `See X`). A confirm button is the bare verb, since the title names the subject (`Delete`, never `Delete account`; `check:source-conventions` `confirm-label` fails `Delete`, `Remove`, `Revoke`, `Disconnect` or `Leave` followed by any word but `all`). A pending label is the `-ing` form with `…` (`Deleting…`); a done label is `Copied`, never `Copied!`. Each verb has one mark, the one its `…/components/row-actions` builder uses (the table is `sim-styling.md` "One mark per verb"); `check:source-conventions` `action-icon` fails a menu action or labelled control whose literal label and icon disagree, an emcn `Try again`/`Retry` control with no icon, and any label-and-icon pair naming a place with another place's mark.

## Checked and review-only

`check:source-conventions` (`scripts/source-conventions/copy.ts`, whose header gives each rule's exact scope) enforces these rules of this file:

- `ui-copy`: `Couldn't …` on error toasts (every form: `toastError`, `toast.error`, `toast({ message, variant: 'error' })`) and in copy props and JSX text, never `Failed to`/`Could not`/`Unable to`; `Couldn't <verb> the|a|an|that|this|your …` in any string outside the public pages; placeholders (`Enter …`, `Select a/an/the …`, `Choose …`, `Search {noun}…`); a question as a title; `Copied!`; a toast title's trailing period, in any non-API module; a `Select a/an/the …` line (`No {noun} selected`) and a `No … found` line (`No matching {noun}`); `will be` in a confirm body; and in product copy `!`, `successfully`, `Are you sure`, `Go back`, `Create new`/`Add new`, `See …` on a command, `Delete selected`, `no longer available`/`no longer exists`.
- `confirm-label` (in `controls.ts`): a confirm button is the bare verb.
- `copy-period` and `page-description-period`: the trailing period, both ways.
- `client-error-copy`: an `Error` client code throws.
- `count-label`: hand-rolled plurals.
- `toast-shape`, `toast-title-only`, `toast-error-helper`: the toast rules above.
- `user-facing-error`: raw error text shown.
- `hand-rolled-state`: a muted `No …` line, a `ResourceLoadError` rebuilt from one query (read off it or destructured from its hook), and a `role='status'` element holding only a `Spinner` and an `sr-only` label (`LoadingStatus`, `inline` in a line or row).
- `action-icon` (in `components.ts`): a `Try again` or `Retry` control with no icon.
- `ascii-ellipsis` and `locale-format`: `…`, and dates, times and counts through the shared formatters.

Review-only, with no check: whether secondary copy should exist at all ("By kind of copy"); sentence case; straight apostrophes; `Back` versus `Back to X`; `Try again` versus `Retry`; a pending label's `-ing…` form; `New X` versus `Create X` versus `Add X` beyond `Create new`/`Add new`; a `Tooltip` that repeats an icon-only control's label (`icon-only-label` only checks that the `aria-label` exists); the trailing period in a tooltip or `aria-label`; the `Delete {name}` and `Delete N {nouns}` titles beyond `Delete selected`; a toast's `duration`; and the names and action verbs listed under "Wording" (`action-icon` checks only that a label and its icon agree, and that a retry control has one).
