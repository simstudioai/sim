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
| Toast | Title only; a description only on an error or warning toast, for the failure detail or what to do next (a partial failure is a `toast.warning`); info, success and default `toast({…})` toasts are title-only (`check:source-conventions` `toast-title-only`). An error toast's title is a fixed `Couldn't <verb> <noun>`, never a second sentence or the server's message; raise it with `toastError(title, error)` (`@/lib/api/client/error-toast`), which puts the server's detail in the description through `getUserFacingErrorMessage(error, '')`, so it shows only when there is one. A success toast reads `<Noun> <past participle>`, never verb-first (`Account disconnected`, `3 rows copied`, not `Disconnected account`) | `Couldn't rename chat`, `Link copied` |
| Inline error | A `ChipModalError`, `FieldError`, a field's `error`, a failed item's reason or a toast description shows `getUserFacingErrorMessage(error, fallback)` (`@/lib/api/client/errors`): a 4xx body's message or an error the code raised on purpose, else the caller's fallback for a server fault, a dropped connection or a contract failure (`Couldn't <verb> <noun>` on its own, `''` under a `Couldn't …` title, `'Try again'` for a failed item's reason; a public page's ends in a period); a failed read is a `QueryLoadError`. Never `getErrorMessage(…)` or an `error.message` (`check:source-conventions` `user-facing-error`; the auth pages word their own) | `Couldn't save description` |
| Banner, notice | Live state, a consequence or security only; an upgrade gate is a title and at most one line | |
| Card or row second line | Data only: an email, date, count, status, owner or URL, never prose about the item's type | `ada@example.com` |
| Blurb, marketing line, home caption | None | |
| Heading inside a page | Names what its group holds; never the page title again, nor a generic `Settings`, `General`, `Configuration` or `Manage` | `Instance`, `Browsing`, `Policy` |
| Auth subtitle | Only flow instructions, password rules and the legal line, written as sentences that end in a period (Paper's auth pages) | `We sent a verification code to you@example.com.` |
| Error or public page | Only the line needed to act; its description ends in a period, like an auth subtitle | |
| "Learn more" or docs link | Only when it is the sole route to required information | |
| Empty line | `No X yet`; a search or filter that matched nothing is `No matching X` | `No API keys yet` |

A shared component's description or hint slot is optional and reserves no space when empty.

## Wording

- **Sentence case** everywhere: titles, labels, buttons, menu items, nav entries (`Add override`, `Credential groups`). Proper nouns keep their capitals (`Google Drive`, `BYOK`, `Single sign-on`).
- **Failures** read `Couldn't …` (`Couldn't save secrets`), never `Failed to`, `Could not` or `Unable to`. Product copy (not email templates) never says `successfully`, `Are you sure`, `Create new …` or `Add new …`, never ends in `!`, and a title is never a question. `check:source-conventions` enforces the wording rules in this file: `ui-copy`, `locale-format`, `toast-error-helper` and `user-facing-error` (`scripts/source-conventions/copy.ts`).
- **Retry** is `Try again` on a page's load-failure notification, band and failed pagination (`QueryLoadError`, `ResourceLoadError`); `Retry` on the row of a menu, picker or command palette whose rows failed to load (the shared `DropdownMenuStatus`, `MenuRetryRow`, Combobox rows, the search palette); `Run again` for a domain re-run.
- **A way back** reads `Back`, visible label and aria-label alike, never `Back to X` or `Go back`. Leaving the app or the flow keeps its destination (`Back to Sim`, `Back to chat` in the extension, Auth's `Back to sign in`).
- **One-line copy** has no trailing period: empty lines, hints, tooltips, toasts, one-sentence confirm bodies. Auth and public page descriptions are the exception: they end in a period.
- **Apostrophes** are straight (`'`), never `’`.
- **Ellipsis** is the one character `…`, never `...`: `Search tables…`, `Deleting…`, `Saving…` (`check:source-conventions` fails three dots).
- **Dates**: `Dec 22, 2026` (`formatDate`), or `Dec 22` within the current year (`formatDay`), both from `@sim/utils/formatting` like every formatter below; no ordinals. Usage reads `Last used Dec 22, 2026` or `Never used`. Times, day-times and `YYYY-MM-DD` calendar days (`formatTime`, `formatDayTime`, `formatWeekday`, `formatMonth`) are in `@/lib/core/utils/date-display`; where a zone is pinned (a schedule's, a calendar's, UTC in an email), pass it as `timeZone`, never a hand-built `Intl.DateTimeFormat`.
- **Relative times**: `formatRelativeTime`: `just now`, `5m ago`, `3h ago`, `1d ago`, then the date; a future time reads `in 5m`. Never weeks, months or years ago, and never another relative-time helper.
- **Durations**: `formatDuration`, two largest units: `42s`, `2m 42s`, `1h 5m`.
- **Money**: `formatDollars`: `$1,234.50`.
- **Counts**: `formatCount`: `1,234`. Compact `1.2k` only on chart axes. `check:source-conventions` `locale-format` fails `toLocale*String`, `Intl.DateTimeFormat` and `date-fns` in an app UI module, and in emcn and the extension and desktop windows a `toLocale*String()` with no locale, which formats in the host's.
- **Names**: `Home` (the first item in both sidebars), `Connect` (the organization page for a member's connected accounts; the title only: its search, empty, no-results and error lines call them integrations, as the workspace page does), `Organization settings`, `MCP connections` (servers the workspace calls), `Published MCP servers` (workflows Sim serves over MCP).
- **Create verbs**: the button or menu item that starts making something is `New X` (`New API key`); the create dialog's title is `Create X` and its submit `Create`. `Add X` only attaches something that exists elsewhere (`Add server`, `Add source`, `Add override`).
- **Action verbs**, one word per action: `Open` (in place), `Open in new tab` (only when it opens one), `Pin`/`Unpin`, `Rename`, `Share`, `Duplicate`, `Copy link`, `Copy ID`, `Export`, `Download`, `Move to`, `Delete`, `Add to chat`, `View X` (never `See X`). A confirm button is the bare verb, since the title names the subject (`Delete`, never `Delete account`; `check:source-conventions` `confirm-label`). A pending label is the `-ing` form with `…` (`Deleting…`); a done label is `Copied`, never `Copied!`. Each verb has one mark, the one its `…/components/row-actions` builder uses (the table is `sim-styling.md` "One mark per verb"); `check:source-conventions` `action-icon` fails a menu action or labelled chip whose literal label and icon disagree, and any label-and-icon pair naming a place with another place's mark.
