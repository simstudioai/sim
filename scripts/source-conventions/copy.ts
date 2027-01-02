/**
 * Product copy and formatting (`.claude/rules/sim-ui-copy.md`): error toasts, the wording UI copy
 * avoids, trailing periods, counted nouns, the ellipsis character, empty and load-error states, and
 * dates, times and counts through the shared formatters.
 * "UI module" is `UI_MODULE` in `core.ts`: `apps/sim` `app/` outside `app/api/`, `components/`,
 * and `ee/` outside a feature's server folders. Tests are not read.
 *
 * Every toast rule reads every toast form the same way ({@link toastCall}): `toastError(title, e)`,
 * `toast.<kind>(title, options)` and a plain `toast({ message, variant, … })`, whose `message` is
 * its title and whose literal `variant` is its kind (`default` when omitted).
 *
 * - `ui-copy` (`sim-ui-copy.md`): an error toast's title (`toastError`, `toast.error`,
 *   `toast({ variant: 'error' })`; each branch of a conditional, a template's head) that does not
 *   open `Couldn't `, anywhere in `apps/sim` outside `app/api/`; and, anywhere in `apps/sim` and the
 *   extension and desktop windows outside tests and public pages, a string, template chunk or JSX text that reads `Couldn't <verb> the|a|
 *   an|that|this|your …`, the determiner straight after the verb or past one preposition or `-ing`
 *   word (`Couldn't import from that browser`; a failure reads `Couldn't <verb> <noun>`);
 *   and in UI modules, a copy prop (`title`, `label`, `description`, `fallback`, `disabledReason`,
 *   `placeholder`, `aria-label`, as a JSX attribute or object key) or JSX text that opens
 *   `Failed to` / `Could not` / `Unable to`, a placeholder that opens `Enter `, `Select a `,
 *   `Select an `, `Select the ` or `Choose ` (a picker reads `Select {noun}`), or opens `Search` without being
 *   `Search {noun}…` (and a `searchPlaceholder` that is just `Search…`, but in the generic
 *   Dropdown sub-block, whose options share no noun), a `title` that ends in `?`, and `Copied!`. A toast title that ends in `.`,
 *   in any module the error-toast rule reads. Also in UI modules: JSX text that opens `Select a/an/the ` (a
 *   nothing-picked line reads `No {noun} selected`) or reads `No … found` (`No matching {noun}`),
 *   which is read too in what a copy helper returns or a copy map holds (see `copy-period`), in UI
 *   modules, hooks and stores;
 *   and `will be` in a `ChipConfirmModal`'s `text` (a confirm body is present tense); in UI modules,
 *   hooks and stores outside public pages, an error fallback (the second argument of
 *   `getUserFacingErrorMessage`, `getErrorMessage` or a `describe…Error` helper, or an
 *   `errorFallback` prop or key) that ends `. Try again` or `. Try again.` (the fallback stands
 *   alone; the retry is the control's); and `Re-run`/`Rerun` in any sink `copy-period` reads,
 *   JSX text, a toast title or an `aria-label` (a domain re-run is `Run again`). A `Plus`-led control (`leftIcon={Plus}`, `icon={Plus}`,
 *   a menu item's `icon: Plus`) whose literal label opens `Create ` reads `New …`. Product copy
 *   (UI modules outside the email templates) also never ends in `!`, says `successfully`, opens
 *   `Are you sure`, reads `Go back` or `Create new …`/`Add new …` (a create command is `New …`),
 *   opens `Back to ` outside a public page (a way back reads `Back`; `Back to Sim`, `Back to chat`
 *   and `Back to organization` leave the app, the covering panel or the workspace and keep their
 *   destination), labels a command `See …` (a copy prop, or the text of a chip, button, link or menu row; it is `View …`), or titles a
 *   confirm `Delete selected` (it names the item or the count), in a copy prop, JSX text or a
 *   toast title. A missing item is `<Noun> not found` or `This <noun> is unavailable`: product copy
 *   never says `no longer available` (in any string) or `no longer exists` (in a copy prop, JSX
 *   text or a toast title), and neither says so in an `OrchestrationError`'s message anywhere in
 *   `apps/sim`, which every surface returns to the caller. Other errors, logs and API reference
 *   text are not read.
 * - `toast-error-helper` (`sim-ui-copy.md` "Toast"): `toast.error(…)` whose `description` is
 *   `getUserFacingErrorMessage(error, '')` (what `toastError` does) or a caught error's raw
 *   `error.message` (transport text `toastError` filters out). `lib/api/client/error-toast.ts` is
 *   the helper and is exempt. Covers all of `apps/sim`, hooks included.
 * - `toast-title-only` (`sim-ui-copy.md` "Toast"): `toast.info(…)` or `toast.success(…)` whose
 *   options carry a `description`, or a plain `toast({…})` with a `description` whose `variant` is
 *   not the literal `'error'` or `'warning'`. Only an error or warning toast has a second line,
 *   for the failure detail or what to do next; a partial failure is a `toast.warning`. Every
 *   non-test file.
 * - `user-facing-error` (`sim-ui-copy.md` "Inline error"): in a UI module, a hook under
 *   `apps/sim/hooks/` or a connector's `'use client'` module, raw error text shown as JSX (a child
 *   or a prop), to a state setter (`setError(…)`), in a toast or as an error field of what a `use…`
 *   hook returns, alone or inside `??`/`||`, a conditional's branch, a template, an array or an
 *   object's value: `getErrorMessage(…)`, `toError(…).message`, the `.message` of an error of
 *   unknown origin (a `catch` error, an `onError` handler's first parameter, a query's
 *   `const { error } = useThing()`, a value narrowed by `instanceof Error`, `TypeError`,
 *   `SyntaxError`, `RangeError`, `DOMException` or `ApiClientError` in an `if`, a conditional or
 *   the left of `&&`), a query's or mutation's `save.error?.message`, or a local that holds one
 *   of these; and any of these worked into the message of an error the code throws (a template's
 *   `${getErrorMessage(e)}`, a `+` operand), which `getUserFacingErrorMessage` then shows as
 *   written (a message that is the value alone passes it on and is not read). That text
 *   can be a 5xx's, a dropped connection's or a contract failure's;
 *   `getUserFacingErrorMessage(error, "Couldn't …")` shows only a 4xx body's message or the
 *   caller's copy. An error narrowed to a
 *   class of ours (`if (listing.error instanceof ZipListingError)`, `listing.error instanceof
 *   ZipListingError && listing.error.message`) and react-hook-form's
 *   `fieldState.error` carry our own copy, and the auth pages (`app/(auth)/`) word their own
 *   errors; none counts.
 * - `ascii-ellipsis` (`.claude/rules/sim-ui-copy.md`): a string, template or JSX text literal in an
 *   `apps/sim` UI module (`app/` outside `app/api/`, `components/`, `ee/` outside a feature's server
 *   folders), emcn, or the extension and desktop windows, outside tests, writes three dots where
 *   the copy means `…`: dots that trail a word (`Loading...`) or open an interpolation. Dots that
 *   run into a name or a bracket (`...rest`, `[...a]`) are spread or rest syntax, and dots inside a
 *   sample's quotes, brackets, path or token (`"..."`, `{ ... }`, `https://...`) are placeholders;
 *   neither is counted.
 * - `curly-apostrophe` (`sim-ui-copy.md` "Wording"): a string, template or JSX text literal, in the
 *   modules `ascii-ellipsis` reads, holding a curly quote mark (`‘` or `’`). Copy writes the
 *   straight apostrophe (`Couldn't`, `Sim's`); comments are not read.
 * - `pending-label` (`sim-ui-copy.md` "Wording"): in the same modules, a `pendingLabel` (a JSX
 *   attribute or object key) whose literal text, or a conditional's literal outcome, is not one
 *   `-ing` verb with at most one lowercase word after it and `…` (`Deleting…`, `Signing out…`).
 * - `locale-format` (`sim-ui-copy.md` "Wording"): `.toLocaleString(`, `.toLocaleDateString(`,
 *   `.toLocaleTimeString(`, `new Intl.DateTimeFormat(`, `new Intl.NumberFormat(` (but a
 *   `style: 'currency'` one, for an amount in an invoice's own currency), `new
 *   Intl.RelativeTimeFormat(` or a `date-fns` import in a UI module. Dates,
 *   times and counts go through the shared formatters (`formatDate`, `formatDay`,
 *   `formatRelativeTime`, `formatCount` in `@sim/utils/formatting`; `lib/core/utils/date-display`)
 *   so every surface reads the same.
 *   In emcn and the extension and desktop shells, which may pass an explicit locale, only a
 *   `toLocale*String()` with no arguments counts: it formats in the host's locale, so the server
 *   render and the browser can disagree.
 * - `copy-period` (`sim-ui-copy.md` "Wording"): one-line copy that ends in a period, in a UI module,
 *   a hook, a store, or the extension and desktop windows (`apps/extension/src`,
 *   `apps/desktop/src/renderer`, tests aside): a copy prop or key (`description`, `disabledReason`, `emptyLabel`,
 *   `error`, `fallback`, `hint`, `label`, `message`, `placeholder`, `reason`, `text`, `title`; each
 *   outcome of a conditional or `??`/`||`, a template's tail or, when it ends in an interpolation,
 *   that value's end, a segmented body's last segment), a local named for its copy
 *   (`seatLimitReason`, `emptyLabel`: a camelCase name ending in `Hint`, `Reason`, `Description`,
 *   `Placeholder`, `Fallback`, `Label`, `Title`, `Error`, `Message` or `Consequence`) or a key named
 *   for it (`unavailableMessage`, `lockReason`, `revokeConsequence`: ending in `Message`, `Reason`,
 *   `Label`, `Description`, `Hint` or `Consequence`; not `ariaLabel`), a `…Consequence` prop,
 *   each unless its value has a line break, what a copy helper returns (a camelCase function
 *   named for its copy: `…Message`, `…Reason`, `…Label`, `…Text`, `…Hint`, `…Notice`,
 *   `…Title`, `…Description` or `…Error`), each value of a copy map (`…_MESSAGES`, `…_REASONS`, `…_LABELS`,
 *   `…_TEXT`, `…_HINTS`, `…_NOTICES`, `…_TITLES`, `…_DESCRIPTIONS`, singular too), the fallback of
 *   `getUserFacingErrorMessage`/`getErrorMessage`, a `set…Error(…)` argument, and the own text of
 *   `ChipModalError`, `EmptyLine`, `EmptyState`, `FieldError` and `LoadingStatus`, and the JSX text
 *   any other element ends with when its children are only text, expressions and inline elements
 *   (`<p>{name} is taken. Rename yours.</p>`, `<li>Click <strong>Create</strong>.</li>`; not a
 *   code element, a markdown or prose renderer, or text that ends in a path, URL, file name or
 *   number). An ellipsis and `e.g.`/`i.e.`/`etc.`/`Inc.`/`vs.` are not periods, and in a segmented
 *   body (a `text` value, or an array holding a string) a segment another segment follows is
 *   mid-body. Public pages (see `page-description-period`), the email templates and the web app
 *   manifest are not read; a page-shell description is `page-description-period`'s, so write it in
 *   place, not in a local. A tooltip's `content` and an `aria-label` are not read.
 * - `copy-voice` (`sim-ui-copy.md` "Voice"): product copy, read where `copy-period` reads it (and
 *   in the same modules) plus JSX text, a toast's title and the message of an error the code
 *   throws (`getUserFacingErrorMessage` shows it as written), that joins two clauses with a
 *   semicolon (`word; word`, not a CSS declaration list) or a `, so` chain, or says `please`,
 *   `in order to` or `lets you`, or opens a sentence `You can` (but `You can restore …`, a delete
 *   confirm's reassurance). The public pages, written as sentences, are read for the joined
 *   clauses only. Each literal piece is read on its own, so nothing matches across a template's
 *   interpolation. A tooltip's content, an `aria-label` and other strings are not read.
 * - `ui-internal-terms` (`sim-ui-copy.md` "Voice"): copy in the sinks `copy-voice` reads but an
 *   error's message (an invariant may name the code), in product modules, public pages and emcn
 *   (not the email templates), that names an implementation term: `Mothership`, `Copilot` (not
 *   `GitHub Copilot`), `principal` (not `Service principal`), `use case`, `seat class`,
 *   `workspace key`, `orchestrat…`, `subblock`, `hydrat…`, `payload`, `enum`, `UUID`, `tag slot`,
 *   `partial results`, `loaded options` or `execution(s)`/`execute(d|s)`/`executing` (a run; the
 *   deploy API tab's `Start execution` names the API call and stays). An `aria-label` is read
 *   too: a screen reader speaks it.
 * - `page-description-period` (`sim-ui-copy.md` "Auth subtitle", "Error or public page"): the
 *   `description` (or `subtitle`) of an `AuthHeader`, `AuthStatusContent`, `DesktopHandoffShell`,
 *   `PublicFileAuthShell`, `ErrorShell` or `WorkspaceStatusCard` that does not end in `.` or `…`.
 *   A public page is a module under `app/` `(auth)`, `(interfaces)`, `f`, `invite`, `offers`,
 *   `desktop`, `oauth`, `oauth-error`, `cli`, `credential-groups`, `knowledge/github/setup`,
 *   `marketplace`, `unsubscribe` or `access-requests`, the root `global-error.tsx`
 *   and `not-found.tsx`, or any module that imports `@sim/auth-ui`.
 * - `client-error-copy` (`sim-ui-copy.md` "Inline error"): `new Error(…)` or another `new …Error(…)`
 *   in client code (a UI module, a hook, a store, a `'use client'` module, or the extension and
 *   desktop windows) whose message opens
 *   `Failed to`, `Could not` or `Unable to`, or (outside a public page) ends in a period.
 *   `getUserFacingErrorMessage` shows a plain error's message as written, so it is copy.
 * - `count-label` (`sim-ui-copy.md` "Wording"): a function named `plural`/`pluralize` anywhere in
 *   `apps/sim` outside tests and the email templates; and in a UI module, hook or store, a `n === 1 ? '' : 's'` suffix (either order,
 *   `es` too), a `noun(s)` in a string or JSX text outside a log line, or a count followed by up to
 *   two words and a one-word noun chosen on that same count (`=== 1`, or `!== 1` / `> 1` with the
 *   branches swapped: `${n} ${n === 1 ? 'file' : 'files'}` in a template,
 *   `{n} unchanged {n !== 1 ? 'lines' : 'line'}` in JSX), which is `countLabel(n, 'file')` written
 *   by hand. Any other `=== 1 ? 'x' : 'xs'` (a figure and its unit in separate spans) is left alone.
 *   `countLabel` writes counted nouns.
 * - `toast-shape` (`sim-ui-copy.md` "Toast"), anywhere in `apps/sim`: a toast other than a
 *   warning whose title reports `${a} of ${b}` (a partial result), and a `toast.success`
 *   title that reads as a sentence (`is now`, `has been`, `was`, `is off`).
 * - `toast-duration` (`sim-ui-copy.md` "Toast"), every non-test file: a toast (any form, either
 *   branch of conditional options, options a local `const` holds) whose `duration` is a number
 *   literal other than `0`. The
 *   provider already times each kind (10s for an error or warning, 5s for the rest), so a literal
 *   either repeats that default or is a deliberate hold that needs a named constant saying why.
 * - `column-header` (`sim-ui-copy.md` "Wording"): in a `…columns.ts` file under `apps/sim/app`, a
 *   column whose literal `id` is `owner`, `updated` or `name` and whose literal `header` is not
 *   `Owner`, `Last updated` or `Name`, so every list heads the same column the same way.
 * - `empty-line-action` (`sim-styling.md` "Never"): an `EmptyLine` that renders a control inside
 *   it: a `Button`, `Chip`, `ChipLink`, `Link`, `a` or `button`, or any element with an `onClick` or
 *   `href`. An empty line is one muted line of text; a way out of the empty state sits beside it.
 * - `hand-rolled-state` (`sim-ui-copy.md` "Empty line", "Inline error", "Loading"): in a UI module,
 *   a `<p>` or `<div>` whose own text opens `No ` and whose class holds `text-[var(--text-muted)]`
 *   (an `EmptyLine`); a `ResourceLoadError` whose `onRetry` only refetches one query and whose
 *   `isRetrying` is that query's `isFetching`, read as `q.refetch`/`q.isFetching` or as fields
 *   destructured from one hook call (`const { refetch, isFetching } = useThing()`) (a
 *   `QueryLoadError`); an element with a literal `role='status'` whose only children are a
 *   `Spinner` and an `sr-only` label (a `LoadingStatus`, `inline` inside a line or row); and a
 *   `DropdownMenuItem` with a literal `disabled`, no `onSelect`, `onClick`, `asChild` or spread, and
 *   only text or a non-JSX expression inside (a menu's empty line, `DropdownMenuEmpty`).
 * - `optional-marker` (`sim-styling.md` "Chip Components (consumer usage)"): in a UI module outside the public pages,
 *   a field's `title` or `label` (a JSX attribute or object key; each outcome of a conditional or
 *   `??`/`||`, a template's static tail) that ends in `(optional)`. A required field passes
 *   `required` (the title's `*` and `aria-required`); an optional one carries no marker. The
 *   public pages are `@sim/auth-ui`, whose `AuthField` has no `required` mark to set against.
 * - `selection-summary` (`emcn-components.md` "Multi-select trigger text"): in a UI module, a
 *   picker's trigger text written by hand: a count followed by ` selected` (a template's tail or
 *   JSX text after an interpolation) in an `overlayContent`, `overlayLabel` or `displayLabel`
 *   (a JSX attribute or object key, following a local it names), and anywhere a count followed by
 *   a plural noun and ` selected` (`${n} servers selected`). Every multi-select picker's trigger
 *   reads the picked option's label for one and `N selected` for more, which `selectionSummary`
 *   from `@sim/emcn` writes and Combobox and ChipDropdown already show. A selection bar's
 *   `N selected` is not a picker's and is not read.
 * - `required-mark` (`sim-styling.md` "Chip Components (consumer usage)"): in a UI or emcn module
 *   other than emcn's `Label`, a JSX element whose only content is `*` (text or a string child): a
 *   hand-rolled required marker. `Label`'s `required` renders the one muted, `aria-hidden` marker.
 * - `busy-reason-literal` (`sim-ui-copy.md` "Tooltip"): the string `'Wait for the current change to
 *   finish'` in an `apps/sim` or emcn module anywhere but its one definition, emcn's
 *   `export const BUSY_DISABLED_REASON` in `chip-modal.tsx`. Every control paused by a change in flight gives the same reason, so the copies
 *   import it instead of retyping it, and a rewording lands everywhere at once.
 */
import {
  attributeExpression,
  attributeNamed,
  boundName,
  type Check,
  classNameText,
  FUNCTION_NODES,
  hasSpreadAttribute,
  isCallExpression,
  isMemberExpression,
  jsxAttributeName,
  jsxAttributeText,
  jsxElementName,
  lineOf,
  type Node,
  ownText,
  propertyKeyName,
  type RuleSet,
  stringChunks,
  stringValue,
  titleStarts,
  unwrap,
  type Violation as SourceViolation,
  walk,
} from './core'

const FIXES = {
  'ui-copy':
    'Reword the copy the detail line quotes as .claude/rules/sim-ui-copy.md says ("By kind of copy" and "Wording").',
  'toast-error-helper':
    'Call `toastError(title, error)` from `@/lib/api/client/error-toast`; it already puts `getUserFacingErrorMessage(error, \'\')` in the description (.claude/rules/sim-ui-copy.md "Toast").',
  'toast-title-only':
    'Fold the description into a title-only line, or raise a partial failure as `toast.warning` with its detail (.claude/rules/sim-ui-copy.md "Toast").',
  'user-facing-error':
    'Show `getUserFacingErrorMessage(error, "Couldn\'t <verb> <noun>")` from `@/lib/api/client/errors` (or `toastError(title, error)`, or `<QueryLoadError>` for a failed read), never raw error text (.claude/rules/sim-ui-copy.md "Inline error").',
  'ascii-ellipsis':
    'Write the ellipsis character `…` in UI copy, never three dots (.claude/rules/sim-ui-copy.md).',
  'curly-apostrophe':
    'Write the straight apostrophe `\'` in UI copy, never a curly `‘` or `’` (.claude/rules/sim-ui-copy.md "Wording").',
  'pending-label':
    'Word the pending label as the verb in flight with an ellipsis: `Deleting…`, `Signing out…` (.claude/rules/sim-ui-copy.md "Wording").',
  'copy-period':
    'Drop the trailing period: one-line copy (a description, hint, label, placeholder, fallback, inline error, empty line or toast) is not a sentence. Only auth and public page descriptions end in one (.claude/rules/sim-ui-copy.md "Wording").',
  'copy-voice':
    'Reword the copy the detail line quotes as .claude/rules/sim-ui-copy.md "Voice" says: split two thoughts into two short sentences (no semicolon, no `, so` chain), and cut `please`, `in order to`, `lets you` and an opening `You can` (keep `You can restore …` in a delete confirm).',
  'ui-internal-terms':
    'Name what the person sees (`Assistant`, `Search`, `Admin`, `No matching options`), never an implementation term such as Mothership, principal, use case, seat class, payload or tag slot (.claude/rules/sim-ui-copy.md "Voice").',
  'page-description-period':
    'End the description with a period: an auth, public or error page description is written as a sentence (.claude/rules/sim-ui-copy.md "Auth subtitle").',
  'client-error-copy':
    'Word a client error\'s message as copy (`Couldn\'t <verb> <noun>`, no trailing period), since `getUserFacingErrorMessage` shows it as written; or drop the message from the UI (.claude/rules/sim-ui-copy.md "Inline error").',
  'count-label':
    'Write a counted noun with `countLabel(count, one, many?)` from `@/lib/core/utils/count-label`, never a hand-rolled plural, `(s)` or a local `plural` helper (.claude/rules/sim-ui-copy.md "Wording").',
  'toast-duration':
    'Drop the `duration`: the provider dismisses an error or warning after 10s and any other toast after 5s. Keep `0` for a toast that must stay, and name any other hold as a constant that says why (`BLOCKED_TOAST_MS`) (.claude/rules/sim-ui-copy.md "Toast").',
  'toast-shape':
    'Raise a partial result (`N of M …`) as `toast.warning`, and word a success toast `<Noun> <past participle>` (.claude/rules/sim-ui-copy.md "Toast").',
  'hand-rolled-state':
    'Render an empty line with `EmptyLine` from `@sim/emcn` (`DropdownMenuEmpty` inside a menu or picker, never a disabled `DropdownMenuItem`), and a failed read with `<QueryLoadError query={query} fallback=…>` (.claude/rules/sim-ui-copy.md "Empty line" and "Inline error").',
  'empty-line-action':
    'Take the action out of the `EmptyLine`: it is one muted line of text. An empty result with a way to fix it is the muted line with one bare `Chip` or `ChipLink` beside it, the pattern `ResourceNoResults` draws (`No matching …` with its clear chip; use it for a search or filter that matched nothing), or an `EmptyState` with its `action` for a whole view (.claude/rules/sim-styling.md "Never").',
  'column-header':
    "Head the column as every other list does: `owner` is 'Owner', `updated` is 'Last updated', `name` is 'Name' (.claude/rules/sim-ui-copy.md \"Wording\").",
  'locale-format':
    'Format through the shared helpers: `formatDate`, `formatDay`, `formatRelativeTime`, `formatDateTime`, `formatCount`, `formatDuration` (`@sim/utils/formatting`) or `@/lib/core/utils/date-display`, never `toLocale*String`, `Intl.DateTimeFormat`/`NumberFormat`/`RelativeTimeFormat` or `date-fns` in a component (.claude/rules/sim-ui-copy.md "Wording").',
  'optional-marker':
    "Drop `(optional)` from the field's title or label: an optional field carries no marker, and a field the form can't submit without passes `required` (the title's `*` and `aria-required`) (.claude/rules/sim-styling.md \"Chip Components (consumer usage)\").",
  'selection-summary':
    'Drop the hand-written trigger text: Combobox and ChipDropdown already show the picked label for one and `N selected` for more. Where a picker must name its picks itself, write `selectionSummary(count, firstLabel)` from `@sim/emcn` (.claude/rules/emcn-components.md "Multi-select trigger text").',
  'required-mark':
    'Pass `required` to the field\'s label instead of writing its `*`: emcn `Label` (through `SettingsField`, `ChipModalField` or a bare `Label`) renders the one muted marker, and the caller sets `aria-required` on the control (.claude/rules/sim-styling.md "Chip Components (consumer usage)").',
  'busy-reason-literal':
    'Import `BUSY_DISABLED_REASON` from `@sim/emcn` instead of retyping `\'Wait for the current change to finish\'` (.claude/rules/sim-ui-copy.md "Tooltip").',
}

type CopyRule = keyof typeof FIXES
type Violation = SourceViolation<CopyRule>

/**
 * Three dots that trail a word or open an interpolation: copy. Dots that run into a name or a
 * bracket (`...rest`, `[...a]`), or that sit inside a sample's quotes, brackets, path or token
 * (`"..."`, `{ ... }`, `https://...`, `xoxb-...`), are code and stay ASCII.
 */
const ASCII_ELLIPSIS = /(?<![[{("'/:\-\s.])\.\.\.(?![\w$[{(.\]})"'])/g

function findAsciiEllipses(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const texts = stringChunks(program)
  walk(program, (node) => {
    if (node.type === 'JSXText') texts.push({ text: node.value as string, line: lineOf(node) })
  })
  for (const { text, line } of texts) {
    for (const match of text.matchAll(ASCII_ELLIPSIS)) {
      const linesBefore = text.slice(0, match.index).split('\n').length - 1
      const lineText = text.split('\n')[linesBefore].trim()
      violations.push({ rule: 'ascii-ellipsis', file, line: line + linesBefore, detail: lineText })
    }
  }
  return violations.sort((a, b) => a.line - b.line)
}

/** A curly single quote mark; `\u` escapes and HTML entities are read decoded. */
const CURLY_APOSTROPHE = /[\u2018\u2019]/

function findCurlyApostrophes(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const texts = stringChunks(program)
  walk(program, (node) => {
    if (node.type === 'JSXText') texts.push({ text: node.value as string, line: lineOf(node) })
  })
  for (const { text, line } of texts) {
    text.split('\n').forEach((row, offset) => {
      if (CURLY_APOSTROPHE.test(row)) {
        violations.push({ rule: 'curly-apostrophe', file, line: line + offset, detail: row.trim() })
      }
    })
  }
  return violations.sort((a, b) => a.line - b.line)
}

/** One `-ing` verb, at most one lowercase word after it, and the ellipsis. */
const PENDING_LABEL = /^[A-Z][a-z]+ing(?: [a-z]+)?…$/

/** The literal text each outcome of a value can take; a computed outcome is skipped. */
function literalOutcomes(node: Node | undefined): string[] {
  const current = unwrap(node)
  if (current?.type === 'ConditionalExpression') {
    return [
      ...literalOutcomes(current.consequent as Node),
      ...literalOutcomes(current.alternate as Node),
    ]
  }
  const text = stringValue(current)
  return text === undefined ? [] : [text]
}

function findPendingLabels(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    const value =
      node.type === 'JSXAttribute' && jsxAttributeName(node) === 'pendingLabel'
        ? attributeExpression(node)
        : node.type === 'ObjectProperty' && propertyKeyName(node) === 'pendingLabel'
          ? (node.value as Node)
          : undefined
    for (const text of literalOutcomes(value)) {
      if (!PENDING_LABEL.test(text)) {
        violations.push({ rule: 'pending-label', file, line: lineOf(node), detail: text })
      }
    }
  })
  return violations
}

/** The one module that may build an error toast from `getUserFacingErrorMessage` by hand. */
const ERROR_TOAST_HELPER = 'apps/sim/lib/api/client/error-toast.ts'

/** Copy-bearing props whose text is read as a label, heading or notice. */
const COPY_PROPS = new Set([
  'title',
  'label',
  'description',
  'fallback',
  'disabledReason',
  'placeholder',
  'aria-label',
])

const FAILURE_WORDING = /^(?:Failed to|Could not|Unable to) /

/** The `toast.<kind>(title, options?)` methods emcn's `toast` has. */
const TOAST_METHODS = new Set(['success', 'error', 'info', 'warning'])

/** One toast call, however it is written. */
interface ToastCall {
  /** As written, for a finding's detail: `toastError`, `toast.success`, `toast`. */
  callee: string
  /**
   * The variant it shows: `error` for `toastError` and `toast.error`, the method's for
   * `toast.<kind>`, and a plain `toast({…})`'s literal `variant` (`default` when omitted,
   * `undefined` when it is not a literal).
   */
  variant: string | undefined
  /** The title: the first argument, or a plain `toast({…})`'s `message`. */
  title: Node | undefined
  /** The options object, when written in place (a plain `toast({…})`'s only argument). */
  options: Node | undefined
  /** The options argument as written, object or not (`cond ? { action } : undefined`). */
  optionsArg: Node | undefined
}

function hasProperty(options: Node, name: string): Node | undefined {
  return (options.properties as Node[]).find(
    (property) => property.type === 'ObjectProperty' && propertyKeyName(property) === name
  )
}

/**
 * `toastError(title, error)`, `toast.<kind>(title, options?)` or a plain `toast({ message, … })`,
 * read the same way so every toast rule covers every form.
 */
function toastCall(node: Node): ToastCall | undefined {
  if (node.type !== 'CallExpression') return
  const callee = node.callee as Node
  const args = node.arguments as Node[]
  if (callee.type === 'Identifier' && callee.name === 'toastError') {
    return {
      callee: 'toastError',
      variant: 'error',
      title: args[0],
      options: undefined,
      optionsArg: args[2],
    }
  }
  if (callee.type === 'Identifier' && callee.name === 'toast') {
    const options = unwrap(args[0])
    if (options?.type !== 'ObjectExpression') {
      return {
        callee: 'toast',
        variant: undefined,
        title: undefined,
        options: undefined,
        optionsArg: args[0],
      }
    }
    const variant = hasProperty(options, 'variant')
    return {
      callee: 'toast',
      variant: variant ? stringValue(unwrap(variant.value as Node)) : 'default',
      title: hasProperty(options, 'message')?.value as Node | undefined,
      options,
      optionsArg: options,
    }
  }
  if (
    callee.type !== 'MemberExpression' ||
    callee.computed ||
    (callee.object as Node).type !== 'Identifier' ||
    (callee.object as Node).name !== 'toast'
  ) {
    return
  }
  const method = (callee.property as Node).name as string
  if (!TOAST_METHODS.has(method)) return
  const options = unwrap(args[1])
  return {
    callee: `toast.${method}`,
    variant: method,
    title: args[0],
    options: options?.type === 'ObjectExpression' ? options : undefined,
    optionsArg: args[1],
  }
}

/** A caught error's raw text: `error.message`, `err.message`, `saveError.message`. */
const ERROR_BINDING = /^(?:e|err|error|cause|[a-z][A-Za-z0-9]*Error)$/

/**
 * `getUserFacingErrorMessage(error, '')`, alone or `|| undefined` (the body of `toastError`), or a
 * caught error's raw `error.message`, which shows transport text `toastError` would filter out.
 */
function isToastErrorDescription(value: Node | undefined): boolean {
  let current = unwrap(value)
  if (
    current?.type === 'MemberExpression' &&
    !current.computed &&
    (current.property as Node).name === 'message' &&
    (current.object as Node).type === 'Identifier' &&
    ERROR_BINDING.test((current.object as Node).name as string)
  ) {
    return true
  }
  if (
    current?.type === 'LogicalExpression' &&
    current.operator === '||' &&
    (current.right as Node).type === 'Identifier' &&
    (current.right as Node).name === 'undefined'
  ) {
    current = unwrap(current.left as Node)
  }
  if (current?.type !== 'CallExpression') return false
  const callee = current.callee as Node
  const args = current.arguments as Node[]
  return (
    callee.type === 'Identifier' &&
    callee.name === 'getUserFacingErrorMessage' &&
    args.length === 2 &&
    stringValue(args[1]) === ''
  )
}

function findHandRolledErrorToasts(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    const call = toastCall(node)
    if (call?.variant !== 'error' || !call.options) return
    const description = hasProperty(call.options, 'description')
    if (description && isToastErrorDescription(description.value as Node)) {
      violations.push({ rule: 'toast-error-helper', file, line: lineOf(node), detail: call.callee })
    }
  })
  return violations
}

/** Variants that may carry a description; a variant that is not a literal counts as neither. */
const DESCRIBED_VARIANTS = new Set(['error', 'warning'])

/** A toast with a `description` whose variant is title-only (info, success or the default). */
function findDescribedPlainToasts(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    const call = toastCall(node)
    if (!call?.options || !hasProperty(call.options, 'description')) return
    if (call.variant !== undefined && DESCRIBED_VARIANTS.has(call.variant)) return
    violations.push({ rule: 'toast-title-only', file, line: lineOf(node), detail: call.callee })
  })
  return violations
}

/** `.message` or `?.message`. */
function isMessageRead(node: Node): boolean {
  return (
    (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') &&
    !node.computed &&
    (node.property as Node).name === 'message'
  )
}

/**
 * What a scope knows, by access path (`err`, `listing.error`): `caught` paths hold an error of
 * unknown origin (a `catch` or `onError` error, a hook's destructured `error`, or a value narrowed
 * by `instanceof Error`); `ours` paths are narrowed to an error class of ours, whose message the
 * code wrote; `raw` names hold raw error text; `hook` is set inside a `use…` hook.
 */
interface ErrorScope {
  caught: Set<string>
  ours: Set<string>
  raw: Set<string>
  hook: boolean
}

function innerScope(scope: ErrorScope, hook = scope.hook): ErrorScope {
  return {
    caught: new Set(scope.caught),
    ours: new Set(scope.ours),
    raw: new Set(scope.raw),
    hook,
  }
}

/** The access path of `a` or `a.b?.c`, or `undefined` for anything computed or called. */
function pathOf(node: Node | undefined): string | undefined {
  const current = unwrap(node)
  if (current?.type === 'Identifier') return current.name as string
  if (!current || !isMemberExpression(current) || current.computed) return undefined
  const head = pathOf(current.object as Node)
  return head && `${head}.${(current.property as Node).name as string}`
}

/** A name that holds an error: `error`, `saveError`, `inventoryError`. */
const ERROR_KEY = /^(?:error|[a-z][A-Za-z0-9]*Error)$/

/** `toError(x)`, which wraps any value as an `Error` and keeps whatever text it carried. */
function isToErrorCall(node: Node | undefined): boolean {
  const current = unwrap(node)
  if (!current || !isCallExpression(current)) return false
  const callee = current.callee as Node
  return callee.type === 'Identifier' && callee.name === 'toError'
}

/**
 * Raw error text: `getErrorMessage(…)`, `toError(…).message`, a caught error's `.message`, a
 * query's or mutation's `save.error.message`, or a local that holds one of these.
 */
function isRawErrorText(node: Node, scope: ErrorScope): boolean {
  if (node.type === 'Identifier') return scope.raw.has(node.name as string)
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = node.callee as Node
    return callee.type === 'Identifier' && callee.name === 'getErrorMessage'
  }
  if (!isMessageRead(node)) return false
  return isToErrorCall(node.object as Node) || isUnknownError(node.object as Node, scope)
}

/**
 * An error of unknown origin: a caught one, a query's or mutation's `save.error`, or either side of
 * `linkError ?? registerError`. A record's error field (`data.attempt.error`) and react-hook-form's
 * `fieldState.error`, which carries the schema's copy, are not.
 */
function isUnknownError(node: Node, scope: ErrorScope): boolean {
  const object = unwrap(node)
  if (object?.type === 'LogicalExpression') {
    return isUnknownError(object.left as Node, scope) || isUnknownError(object.right as Node, scope)
  }
  const path = pathOf(object)
  if (path && scope.ours.has(path)) return false
  if (path && scope.caught.has(path)) return true
  if (!object || !isMemberExpression(object) || object.computed) return false
  const owner = unwrap(object.object as Node)
  return (
    ERROR_BINDING.test((object.property as Node).name as string) &&
    owner?.type === 'Identifier' &&
    owner.name !== 'fieldState'
  )
}

/**
 * The raw error texts an expression shows: itself, or reached through `??`/`||`/`&&`, a
 * conditional's branches, a template's slots, and (unless `textOnly`) an array's items, an
 * object's values or an arrow's expression body (`setState((prev) => ({ ...prev, error }))`).
 */
function shownRawErrors(
  node: Node | undefined,
  scope: ErrorScope,
  found: Node[] = [],
  textOnly = false
): Node[] {
  const current = unwrap(node)
  if (!current) return found
  if (isRawErrorText(current, scope)) {
    found.push(current)
    return found
  }
  const next = (child: unknown) => shownRawErrors(child as Node, scope, found, textOnly)
  switch (current.type) {
    case 'LogicalExpression':
      next(current.left)
      if (current.operator === '&&') {
        shownRawErrors(
          current.right as Node,
          narrowedScope(current.left as Node, scope),
          found,
          textOnly
        )
      } else {
        next(current.right)
      }
      break
    case 'ConditionalExpression': {
      const narrowed = narrowedScope(current.test as Node, scope)
      shownRawErrors(current.consequent as Node, narrowed, found, textOnly)
      next(current.alternate)
      break
    }
    case 'TemplateLiteral':
      for (const expression of current.expressions as Node[]) next(expression)
      break
    case 'ArrayExpression':
      if (!textOnly) for (const element of current.elements as Node[]) next(element)
      break
    case 'ObjectExpression':
      if (textOnly) break
      for (const property of current.properties as Node[]) {
        if (property.type === 'ObjectProperty') next(property.value)
      }
      break
    case 'ArrowFunctionExpression':
      if (!textOnly && (current.body as Node).type !== 'BlockStatement') next(current.body)
      break
  }
  return found
}

/**
 * Error classes whose message may be anyone's: the platform's, and `ApiClientError`, which carries
 * a response body's text.
 */
const UNKNOWN_ORIGIN_ERRORS = new Set([
  'Error',
  'TypeError',
  'SyntaxError',
  'RangeError',
  'DOMException',
  'ApiClientError',
])

/**
 * The scope of a branch taken when `test` holds, the right side of `test && …` included: `x
 * instanceof Error` (or another class in {@link UNKNOWN_ORIGIN_ERRORS}) makes `x` an error of
 * unknown origin, and `x instanceof ZipListingError` one whose message the code wrote. `x` is a
 * name or a path (`listing.error`); each operand of an `&&` test narrows in turn.
 */
function narrowedScope(test: Node | undefined, scope: ErrorScope): ErrorScope {
  const current = unwrap(test)
  if (current?.type === 'LogicalExpression' && current.operator === '&&') {
    return narrowedScope(current.right as Node, narrowedScope(current.left as Node, scope))
  }
  if (current?.type !== 'BinaryExpression' || current.operator !== 'instanceof') return scope
  const path = pathOf(current.left as Node)
  const right = unwrap(current.right as Node)
  if (!path || right?.type !== 'Identifier') return scope
  const inner = innerScope(scope)
  if (UNKNOWN_ORIGIN_ERRORS.has(right.name as string)) {
    inner.caught.add(path)
    inner.ours.delete(path)
  } else {
    inner.caught.delete(path)
    inner.ours.add(path)
  }
  return inner
}

/** A state setter: `setError(…)`, `setState(…)`. */
function isSetterCall(node: Node): boolean {
  const callee = node.callee as Node
  return callee.type === 'Identifier' && /^set[A-Z]/.test(callee.name as string)
}

/**
 * A function that receives a failure as its first parameter: `onError: (error, variables) => …`,
 * `onError(error) {…}`, `.catch((error) => …)`.
 */
function isErrorHandler(node: Node, parent: Node | undefined): boolean {
  if (node.type === 'ObjectMethod') return propertyKeyName(node) === 'onError'
  if (!parent) return false
  if (parent.type === 'ObjectProperty') return propertyKeyName(parent) === 'onError'
  if (parent.type !== 'CallExpression') return false
  const callee = parent.callee as Node
  return (
    ((callee.type === 'MemberExpression' && (callee.property as Node).name === 'catch') ||
      (callee.type === 'Identifier' && callee.name === 'onError')) &&
    (parent.arguments as Node[]).includes(node)
  )
}

const HOOK_NAME = /^use[A-Z]/

/** `function useThing() {…}` or `const useThing = () => …`. */
function isHook(node: Node, parent: Node | undefined): boolean {
  const id =
    (node.id as Node | null | undefined) ??
    (parent?.type === 'VariableDeclarator' ? (parent.id as Node) : undefined)
  return id?.type === 'Identifier' && HOOK_NAME.test(id.name as string)
}

/** A function passed to `useMemo`: what it returns is the hook's result. */
function isMemoBody(parent: Node | undefined): boolean {
  if (parent?.type !== 'CallExpression') return false
  const callee = parent.callee as Node
  return callee.type === 'Identifier' && callee.name === 'useMemo'
}

/**
 * `const { error } = useThing()` or `const { error: loadError } = useThing()`: the name bound to a
 * query's or mutation's `error`. Another hook's own error field (`uploadError`) carries its copy.
 */
function hookErrorBindings(declarator: Node): string[] {
  const pattern = declarator.id as Node
  const init = unwrap(declarator.init as Node)
  if (pattern.type !== 'ObjectPattern' || init?.type !== 'CallExpression') return []
  const callee = init.callee as Node
  if (callee.type !== 'Identifier' || !HOOK_NAME.test(callee.name as string)) return []
  const names: string[] = []
  for (const property of pattern.properties as Node[]) {
    if (property.type !== 'ObjectProperty' || propertyKeyName(property) !== 'error') continue
    const value = property.value as Node
    const binding = value.type === 'AssignmentPattern' ? (value.left as Node) : value
    if (binding.type === 'Identifier') names.push(binding.name as string)
  }
  return names
}

/**
 * Raw error text shown as JSX, to a state setter, in a toast, or as an error field of what a hook
 * returns (`return { error: query.error?.message }`, directly or from its `useMemo`). Error
 * bindings and locals holding raw text are tracked per function, so a parameter or a later
 * binding of the same name shadows them.
 */
function findRawErrorText(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const flagged = new Set<Node>()
  const flag = (shown: Node | undefined, where: string, scope: ErrorScope, textOnly = false) => {
    for (const raw of shownRawErrors(shown, scope, [], textOnly)) {
      if (flagged.has(raw)) continue
      flagged.add(raw)
      const text =
        raw.type === 'Identifier'
          ? (raw.name as string)
          : isMessageRead(raw)
            ? isToErrorCall(raw.object as Node)
              ? 'toError(…).message'
              : '.message'
            : 'getErrorMessage'
      violations.push({
        rule: 'user-facing-error',
        file,
        line: lineOf(raw),
        detail: `${text} in ${where}`,
      })
    }
  }
  /** The error fields of a hook's result, nested objects and either branch included. */
  const flagErrorFields = (node: Node | undefined, scope: ErrorScope) => {
    const current = unwrap(node)
    if (current?.type === 'LogicalExpression') {
      flagErrorFields(current.left as Node, scope)
      flagErrorFields(current.right as Node, scope)
    } else if (current?.type === 'ConditionalExpression') {
      flagErrorFields(current.consequent as Node, scope)
      flagErrorFields(current.alternate as Node, scope)
    } else if (current?.type === 'ObjectExpression') {
      for (const property of current.properties as Node[]) {
        if (property.type !== 'ObjectProperty') continue
        if (ERROR_KEY.test(propertyKeyName(property) ?? '')) {
          flag(property.value as Node, "a hook's result", scope, true)
        } else {
          flagErrorFields(property.value as Node, scope)
        }
      }
    }
  }
  const children = (node: Node, scope: ErrorScope) => {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
      visit(value, scope, node)
    }
  }
  const visit = (node: unknown, scope: ErrorScope, parent?: Node): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) visit(child, scope, parent)
      return
    }
    const current = node as Node
    if (FUNCTION_NODES.has(current.type)) {
      const inner = innerScope(scope, isHook(current, parent) || (scope.hook && isMemoBody(parent)))
      const handler = isErrorHandler(current, parent)
      for (const [index, param] of (current.params as Node[]).entries()) {
        if (param.type !== 'Identifier') continue
        const name = param.name as string
        inner.raw.delete(name)
        inner.ours.delete(name)
        if (handler && index === 0) inner.caught.add(name)
        else inner.caught.delete(name)
      }
      if (inner.hook && (current.body as Node).type !== 'BlockStatement') {
        flagErrorFields(current.body as Node, inner)
      }
      children(current, inner)
      return
    }
    if (current.type === 'CatchClause') {
      const param = current.param as Node | null
      const inner = innerScope(scope)
      if (param?.type === 'Identifier') {
        inner.caught.add(param.name as string)
        inner.ours.delete(param.name as string)
      }
      children(current, inner)
      return
    }
    if (current.type === 'IfStatement' || current.type === 'ConditionalExpression') {
      visit(current.test, scope, current)
      visit(current.consequent, narrowedScope(current.test as Node, scope), current)
      visit(current.alternate, scope, current)
      return
    }
    if (current.type === 'VariableDeclarator') {
      const id = current.id as Node
      if (id.type === 'Identifier') {
        const name = id.name as string
        if (shownRawErrors(current.init as Node, scope, [], true).length > 0) scope.raw.add(name)
        else scope.raw.delete(name)
      }
      for (const name of hookErrorBindings(current)) {
        scope.caught.add(name)
        scope.ours.delete(name)
      }
    } else if (current.type === 'JSXExpressionContainer') {
      flag(current.expression as Node, 'JSX', scope)
    } else if (current.type === 'CallExpression' && isSetterCall(current)) {
      for (const argument of current.arguments as Node[]) flag(argument, 'a state setter', scope)
    } else if (toastCall(current)) {
      for (const argument of current.arguments as Node[]) flag(argument, 'a toast', scope)
    } else if (errorClassName(current)) {
      for (const part of interpolations((current.arguments as Node[])[0])) {
        flag(part, 'an error message', scope)
      }
    } else if (current.type === 'ReturnStatement' && scope.hook) {
      flagErrorFields(current.argument as Node, scope)
    }
    children(current, scope)
  }
  visit(program, { caught: new Set(), ours: new Set(), raw: new Set(), hook: false })
  return violations
}

const OMNIBOX_PLACEHOLDER = 'Search or enter a URL'

/** The generic Dropdown sub-block: its options have no one noun to search, so it keeps `Search…`. */
const GENERIC_DROPDOWN =
  'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/dropdown/dropdown.tsx'

/** Elements whose own text is a command's label, where `See …` reads `View …`. */
const COMMAND_ELEMENTS = new Set([
  'Chip',
  'ChipLink',
  'Button',
  'Link',
  'DropdownMenuItem',
  'button',
  'a',
])

/** Transactional email templates: their copy follows `constitution.md`, not the product rules. */
const EMAIL_TEMPLATES = 'apps/sim/components/emails/'

/**
 * The fixed text a toast's title ends with, per branch: `'Saved.'`, `` `${n} rows copied.` ``. A
 * template that ends in an interpolation ends with that value, read as {@link copyEnds} reads it
 * (`` `Sent to ${email || 'your email'}` `` ends `your email` when there is no address), and with
 * the text before it where that value is empty.
 */
function titleEnds(node: Node | undefined): string[] {
  const current = unwrap(node)
  if (!current) return []
  if (current.type === 'ConditionalExpression') {
    return [...titleEnds(current.consequent as Node), ...titleEnds(current.alternate as Node)]
  }
  if (current.type === 'StringLiteral') return [current.value as string]
  if (current.type === 'TemplateLiteral') {
    const quasis = current.quasis as Node[]
    const tail = (quasis[quasis.length - 1].value as { cooked: string }).cooked
    if (tail) return [tail]
    // An empty outcome (`${more ? ' Close this tab.' : ''}`) leaves the text before it as the end.
    const before = (quasis.at(-2)?.value as { cooked: string } | undefined)?.cooked ?? ''
    return copyEnds((current.expressions as Node[]).at(-1))
      .map((end) => end || before)
      .filter(Boolean)
  }
  return []
}

/** A missing item worded as copy never words it (`<Noun> not found`, `This <noun> is unavailable`). */
const MISSING_ITEM_WORDING = /\bno longer (?:available|exists)\b/i

/** A way back that leaves the app, the panel covering the chat, or the workspace names where it goes. */
const DESTINATION_BACK_LABELS = new Set(['Back to Sim', 'Back to chat', 'Back to organization'])

/** `Plus`, as a control's leading icon: `leftIcon={Plus}`, `icon={Plus}`, `icon: Plus`. */
function isPlusIcon(node: Node | undefined): boolean {
  const current = unwrap(node)
  return current?.type === 'Identifier' && current.name === 'Plus'
}

/**
 * The literal label of a control led by a `Plus` icon when it opens `Create ` (a JSX element's own
 * text or `label`, or a menu item object's `label`). A `+` starts making something, which reads
 * `New {noun}`; `Create {noun}` titles the dialog and its submit, which carry no `Plus`.
 */
function plusLedCreateLabel(node: Node): string | undefined {
  let label: string | undefined
  if (node.type === 'JSXElement') {
    const icon = attributeNamed(node, 'leftIcon') ?? attributeNamed(node, 'icon')
    if (!isPlusIcon(attributeExpression(icon))) return undefined
    const labelAttribute = attributeNamed(node, 'label')
    label = labelAttribute ? jsxAttributeText(labelAttribute) : ownText(node)
  } else if (node.type === 'ObjectExpression') {
    if (!isPlusIcon(hasProperty(node, 'icon')?.value as Node | undefined)) return undefined
    label = stringValue(unwrap(hasProperty(node, 'label')?.value as Node | undefined))
  }
  // `Create new …` is already flagged as a create command by the wording check.
  return label?.startsWith('Create ') && !label.startsWith('Create new') ? label : undefined
}

function findUiCopy(
  file: string,
  program: Node,
  uiModule: boolean,
  publicPage: boolean
): Violation[] {
  const violations: Violation[] = []
  const productCopy = uiModule && !file.startsWith(EMAIL_TEMPLATES)
  const flag = (node: Node, detail: string) =>
    violations.push({ rule: 'ui-copy', file, line: lineOf(node), detail })
  const checkCopy = (node: Node, prop: string, text: string) => {
    if (FAILURE_WORDING.test(text)) flag(node, `${prop} '${text}' → Couldn't …`)
    if (prop === 'placeholder' && /^Enter /.test(text)) flag(node, `placeholder '${text}'`)
    if (prop === 'placeholder' && /^(?:Select (?:an?|the) |Choose )/.test(text)) {
      flag(node, `placeholder '${text}' → Select {noun}`)
    }
    // An address bar is an omnibox, so it says it takes both: `Search or enter a URL` (sim-ui-copy.md).
    if (
      prop === 'placeholder' &&
      /^Search\b/.test(text) &&
      !/^Search \S.*…$/.test(text) &&
      text !== OMNIBOX_PLACEHOLDER
    ) {
      flag(node, `placeholder '${text}' → Search {noun}…`)
    }
    if (prop === 'title' && text.trimEnd().endsWith('?')) flag(node, `title '${text}'`)
    if (!productCopy) return
    checkWording(node, text)
    if (/^(?:label|aria-label|title)$/.test(prop) && /^See [a-z]/.test(text)) {
      flag(node, `${prop} '${text}' → View …`)
    }
    if (prop === 'title' && /^Delete selected\b/.test(text)) {
      flag(node, `title '${text}' → Delete {name} / Delete N {nouns}`)
    }
  }
  /** Wording no product copy uses, in any copy prop, JSX text or toast title. */
  const checkWording = (node: Node, text: string) => {
    if (/!$/.test(text.trimEnd()) && !/\bCopied!$/.test(text.trimEnd())) {
      flag(node, `'${text}' → no exclamation mark`)
    }
    if (/\bsuccessfully\b/i.test(text)) flag(node, `'${text}' → <Noun> <past participle>`)
    if (/^Are you sure\b/.test(text)) flag(node, `'${text}' → state the consequence`)
    if (/^Go back$/.test(text)) flag(node, `'${text}' → Back`)
    if (!publicPage && /^Back to /.test(text) && !DESTINATION_BACK_LABELS.has(text)) {
      flag(node, `'${text}' → Back`)
    }
    if (/^(?:Create|Add) new\b/.test(text)) flag(node, `'${text}' → New {noun}`)
    if (/\bno longer exists\b/i.test(text)) {
      flag(node, `'${text}' → <Noun> not found / This <noun> is unavailable`)
    }
  }
  walk(program, (node) => {
    const toast = toastCall(node)
    if (toast) {
      for (const end of titleEnds(toast.title)) {
        if (end.endsWith('.')) flag(node, `toast '${end}' → no trailing period`)
      }
      if (productCopy) {
        for (const text of new Set([...titleStarts(toast.title), ...titleEnds(toast.title)])) {
          checkWording(node, text)
        }
      }
      if (toast.variant === 'error') {
        for (const start of titleStarts(toast.title)) {
          if (!start.startsWith("Couldn't ")) flag(node, `error toast '${start}' → Couldn't …`)
        }
      }
      return
    }
    if (!uiModule) return
    if (node.type === 'JSXElement' && jsxElementName(node) === 'ChipConfirmModal') {
      const text = attributeNamed(node, 'text')
      walk(text, (part) => {
        const literal =
          part.type === 'StringLiteral'
            ? (part.value as string)
            : part.type === 'TemplateElement'
              ? (part.value as { cooked: string }).cooked
              : undefined
        if (literal && /\bwill be\b/.test(literal))
          flag(part, `confirm '${literal}' → present tense`)
      })
    }
    if (
      productCopy &&
      node.type === 'JSXElement' &&
      COMMAND_ELEMENTS.has(jsxElementName(node) ?? '') &&
      /^See [a-z]/.test(ownText(node))
    ) {
      flag(node, `'${ownText(node)}' → View …`)
    }
    if (productCopy) {
      const label = plusLedCreateLabel(node)
      if (label) flag(node, `'${label}' → New ${label.slice('Create '.length)}`)
    }
    if (node.type === 'JSXAttribute' || node.type === 'ObjectProperty') {
      const attribute = node.type === 'JSXAttribute'
      const prop = attribute ? jsxAttributeName(node) : propertyKeyName(node)
      const text = attribute ? jsxAttributeText(node) : stringValue(node.value)
      if (prop && text !== undefined && COPY_PROPS.has(prop)) checkCopy(node, prop, text)
      // A picker's search field names what it searches, as a placeholder does.
      if (prop === 'searchPlaceholder' && text === 'Search…' && file !== GENERIC_DROPDOWN) {
        flag(node, "searchPlaceholder 'Search…' → Search {noun}…")
      }
    } else if (node.type === 'JSXText') {
      const text = (node.value as string).trim()
      if (FAILURE_WORDING.test(text)) flag(node, `'${text}' → Couldn't …`)
      if (/\bCopied!/.test(text)) flag(node, `'${text}' → Copied`)
      if (/^Select (?:an?|the) /.test(text)) flag(node, `'${text}' → No {noun} selected`)
      if (/^No .+ found\b/.test(text)) flag(node, `'${text}' → No matching {noun}`)
      if (productCopy) checkWording(node, text)
    } else if (node.type === 'StringLiteral' && /^Copied!$/.test(node.value as string)) {
      flag(node, "'Copied!' → Copied")
    }
    // A missing item is `<Noun> not found` or `This <noun> is unavailable` (sim-ui-copy.md "Missing items").
    const literal =
      node.type === 'StringLiteral' || node.type === 'JSXText'
        ? (node.value as string)
        : node.type === 'TemplateElement'
          ? (node.value as { cooked: string }).cooked
          : undefined
    if (productCopy && literal && /\bno longer available\b/i.test(literal)) {
      flag(node, `'${literal.trim()}' → <Noun> not found / This <noun> is unavailable`)
    }
  })
  return violations
}

/**
 * An `OrchestrationError`'s message is written for the caller, and every surface returns a
 * classified one (`messageForOrchestrationError`), so a missing item there reads as it does in UI
 * copy. Only `new OrchestrationError(code, message)` with the message written in place is read; a
 * message held in a variable, a subclass, other errors and log lines are not.
 */
function findOrchestrationMissingWording(
  file: string,
  program: Node,
  uiModule: boolean
): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'NewExpression') return
    const callee = unwrap(node.callee as Node)
    if (callee?.type !== 'Identifier' || callee.name !== 'OrchestrationError') return
    for (const { text, line } of stringChunks((node.arguments as Node[])[1])) {
      if (!MISSING_ITEM_WORDING.test(text)) continue
      // A UI module's `no longer available` is already flagged as a literal by `findUiCopy`.
      if (uiModule && /\bno longer available\b/i.test(text)) continue
      violations.push({
        rule: 'ui-copy',
        file,
        line,
        detail: `OrchestrationError '${text.trim()}' → <Noun> not found / This <noun> is unavailable`,
      })
    }
  })
  return violations
}

/**
 * A failure that puts an article or determiner before its noun, straight after the verb or past
 * one preposition or `-ing` word: `Couldn't load the changelog`, `Couldn't import from that
 * browser`, `Couldn't start syncing your files`.
 */
const FAILURE_ARTICLE =
  /\bCouldn't [a-z]+ (?:(?:to|from|with|in|on|into|for|of) |[a-z]+ing )?(?:the|an?|that|this|your) /

/**
 * `Couldn't <verb> the|a|an|that|this|your <noun>` in any string, template chunk or JSX text, the
 * determiner straight after the verb or past one preposition or `-ing` word ({@link
 * FAILURE_ARTICLE}): a failure reads `Couldn't <verb> <noun>` (`Couldn't load changelog`,
 * `Couldn't import from browser`). A string that opens `Couldn't` is copy wherever it sits (a
 * toast, a fallback, a prop, an `Error` the UI shows, a server message), so every one is read;
 * public pages write full sentences and are not.
 */
function findFailureArticles(file: string, program: Node): Violation[] {
  const texts = stringChunks(program)
  walk(program, (node) => {
    if (node.type === 'JSXText') texts.push({ text: node.value as string, line: lineOf(node) })
  })
  const violations: Violation[] = []
  for (const { text, line } of texts) {
    const match = FAILURE_ARTICLE.exec(text)
    if (match) {
      violations.push({
        rule: 'ui-copy',
        file,
        line,
        detail: `'${match[0].trim()} …' → Couldn't <verb> <noun>`,
      })
    }
  }
  return violations.sort((a, b) => a.line - b.line)
}

const LOCALE_METHODS = new Set(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'])

/** A list's column file: `columns.ts`, `file-columns.ts`, … under `apps/sim/app`. */
const COLUMNS_FILE = /^apps\/sim\/app\/.*columns\.ts$/

/** The one header a shared column id takes in every list. */
const COLUMN_HEADERS: ReadonlyMap<string, string> = new Map([
  ['owner', 'Owner'],
  ['updated', 'Last updated'],
  ['name', 'Name'],
])

/** A column object (`{ id: 'owner', header: 'Created by' }`) whose header differs from its id's. */
function findColumnHeaders(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'ObjectExpression') return
    const values = new Map<string, Node>()
    for (const property of node.properties as Node[]) {
      const key = property.type === 'ObjectProperty' ? propertyKeyName(property) : undefined
      if (key === 'id' || key === 'header') values.set(key, property.value as Node)
    }
    const id = stringValue(unwrap(values.get('id')))
    const header = stringValue(unwrap(values.get('header')))
    const expected = id === undefined ? undefined : COLUMN_HEADERS.get(id)
    if (!expected || header === undefined || header === expected) return
    violations.push({
      rule: 'column-header',
      file,
      line: lineOf(node),
      detail: `${id} '${header}' → '${expected}'`,
    })
  })
  return violations
}

/** `Intl` formatters the shared helpers stand in for (`Intl.ListFormat` has no helper and is fine). */
const INTL_FORMATTERS = new Set(['DateTimeFormat', 'NumberFormat', 'RelativeTimeFormat'])

/**
 * `new Intl.NumberFormat(locale, { style: 'currency', … })`: an amount in the currency an invoice
 * names, which `formatDollars` (US dollars only) cannot write.
 */
function isCurrencyFormatter(node: Node): boolean {
  const options = unwrap((node.arguments as Node[])[1])
  if (options?.type !== 'ObjectExpression') return false
  return (
    stringValue(unwrap(hasProperty(options, 'style')?.value as Node | undefined)) === 'currency'
  )
}

/**
 * `x.toLocaleString(…)`, `new Intl.DateTimeFormat(…)` and `date-fns` imports in a UI module. With
 * `hostLocaleOnly` (emcn and the shells), only a `toLocale*String()` with no arguments, which
 * formats in whatever locale the host runs, so the server and the browser can disagree.
 */
function findLocaleFormatting(
  file: string,
  program: Node,
  { hostLocaleOnly = false }: { hostLocaleOnly?: boolean } = {}
): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (hostLocaleOnly && !isCallExpression(node)) return
    if (node.type === 'ImportDeclaration') {
      const source = stringValue(node.source) ?? ''
      if (/^date-fns(?:\/|$)/.test(source)) {
        violations.push({ rule: 'locale-format', file, line: lineOf(node), detail: source })
      }
    } else if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
      const callee = unwrap(node.callee as Node)
      if (!callee || !isMemberExpression(callee) || callee.computed) return
      const method = (callee.property as Node).name as string
      if (hostLocaleOnly && (node.arguments as Node[]).length > 0) return
      if (LOCALE_METHODS.has(method)) {
        violations.push({ rule: 'locale-format', file, line: lineOf(node), detail: method })
      }
    } else if (node.type === 'NewExpression') {
      const callee = unwrap(node.callee as Node)
      if (
        callee?.type !== 'MemberExpression' ||
        callee.computed ||
        (callee.object as Node).type !== 'Identifier' ||
        (callee.object as Node).name !== 'Intl'
      ) {
        return
      }
      const formatter = (callee.property as Node).name as string
      if (!INTL_FORMATTERS.has(formatter) || isCurrencyFormatter(node)) return
      violations.push({
        rule: 'locale-format',
        file,
        line: lineOf(node),
        detail: `Intl.${formatter}`,
      })
    }
  })
  return violations
}

/**
 * Auth and public pages, whose descriptions are sentences that end in a period
 * (`sim-ui-copy.md` "Auth subtitle"): the auth group, deployed chats and forms, public files,
 * invites, offers, the desktop, CLI and OAuth hand-offs, credential-group links, the GitHub and
 * marketplace setup pages, unsubscribe, access requests, and the app's root
 * error and not-found pages.
 */
const PUBLIC_PAGE =
  /^apps\/sim\/app\/(?:(?:\(auth\)|\(interfaces\)|f|invite|offers|desktop|oauth|oauth-error|cli|credential-groups|knowledge\/github\/setup|marketplace|unsubscribe|access-requests)\/|(?:global-error|not-found)\.tsx$)/

/**
 * A public page: under {@link PUBLIC_PAGE}, or a module built from `@sim/auth-ui`, which is auth-page
 * chrome wherever it lives (`ee/sso`, Slack Search's connect page).
 */
function isPublicPage(path: string, source: string): boolean {
  return PUBLIC_PAGE.test(path) || /from ['"]@sim\/auth-ui['"]/.test(source)
}

/** Web app metadata, whose copy is marketing (`constitution.md`). */
const METADATA_MODULE = /^apps\/sim\/app\/(?:manifest|robots|sitemap)\.ts$/

/**
 * Shells whose `description` (`subtitle` on a public file's) is a page description: the auth-ui
 * headers, the desktop and public-file hand-offs, the app's error and access-denied pages
 * (`ErrorShell`), and the workspace picker's status card.
 */
const PAGE_DESCRIPTION_SHELLS = new Set([
  'AuthHeader',
  'AuthStatusContent',
  'DesktopHandoffShell',
  'ErrorShell',
  'PublicFileAuthShell',
  'WorkspaceStatusCard',
])

const PAGE_DESCRIPTION_PROPS = new Set(['description', 'subtitle'])

/** Props and keys whose text is one line of copy. */
const ONE_LINE_PROPS = new Set([
  'description',
  'disabledReason',
  'emptyLabel',
  'error',
  'fallback',
  'hint',
  'label',
  'message',
  'placeholder',
  'reason',
  'text',
  'title',
])

/**
 * A local named for the one line of copy it holds: `seatLimitReason`, `emailsHint`, `emptyLabel`,
 * `creationUrlError`, `unavailableMessage`. Only text is read, so a local holding an `Error` adds
 * nothing.
 */
const ONE_LINE_BINDING =
  /^[a-z][A-Za-z0-9]*(?:Hint|Reason|Description|Placeholder|Fallback|Label|Title|Error|Message|Consequence)$/

/**
 * A key named for the one line of copy it holds: `unavailableMessage`, `lockReason`,
 * `emptyDescription`, `revokeConsequence`. `ariaLabel` is an accessible name, not shown copy.
 */
const ONE_LINE_KEY =
  /^(?!ariaLabel$)[a-z][A-Za-z0-9]*(?:Message|Reason|Label|Description|Hint|Consequence)$/

/** A prop named for the consequence a confirm states (`revokeConsequence`): one line of copy. */
const CONSEQUENCE_PROP = /^[a-z][A-Za-z0-9]*Consequence$/

/** A JSX prop whose value is one line of copy: a copy prop, or a `…Consequence`. */
function isOneLineProp(prop: string): boolean {
  return ONE_LINE_PROPS.has(prop) || CONSEQUENCE_PROP.test(prop)
}

/**
 * A local or key named for one line of copy ({@link ONE_LINE_BINDING}, {@link ONE_LINE_KEY}) whose
 * value is not written across lines: a value with a line break (`copilotMessage`, a prompt) is
 * not one line of copy.
 */
function namedOneLine(name: string, binding: boolean, value: Node | undefined): boolean {
  if (!(binding ? ONE_LINE_BINDING : ONE_LINE_KEY).test(name)) return false
  let multiline = false
  walk(value, (node) => {
    const text =
      node.type === 'StringLiteral'
        ? (node.value as string)
        : node.type === 'TemplateElement'
          ? (node.value as { cooked: string }).cooked
          : ''
    if (text.includes('\n')) multiline = true
  })
  return !multiline
}

/** Elements whose own text is one line of copy: an inline error, an empty line, a status. */
const ONE_LINE_ELEMENTS = new Set([
  'ChipModalError',
  'EmptyLine',
  'EmptyState',
  'FieldError',
  'LoadingStatus',
])

/** Elements whose text is code or a key, not copy. */
const CODE_ELEMENTS = new Set(['code', 'kbd', 'pre', 'samp'])

/** Markdown and prose renderers, whose text is a document written in sentences. */
const PROSE_ELEMENT = /Markdown|Streamdown|Prose/

/** Inline elements that format a line's words without breaking it: `Select <strong>Create</strong>.` */
const INLINE_ELEMENTS = new Set(['a', 'b', 'code', 'em', 'i', 'kbd', 'Link', 'strong'])

/**
 * The text an element's line of copy ends with: its last child is a `JSXText`, and every child is
 * text, an expression or an inline element ({@link INLINE_ELEMENTS}):
 * `<p>Delete {name}. It can't be undone.</p>`, `<li>Click <strong>Create</strong>.</li>`. An
 * element holding a block (`<p>Read <span>this</span>.</p>`), a code element, a markdown or prose
 * renderer, and text whose last word is a path, URL, file name or number (`/api/v1.`,
 * `config.yaml.`, `sim.ai.`, `1.`) are not read.
 */
function jsxTextEnd(element: Node): string | undefined {
  const name = jsxElementName(element) ?? ''
  if (CODE_ELEMENTS.has(name) || PROSE_ELEMENT.test(name)) return undefined
  const children = (element.children as Node[]).filter(
    (child) => child.type !== 'JSXText' || (child.value as string).trim() !== ''
  )
  const last = children.at(-1)
  if (last?.type !== 'JSXText') return undefined
  const inline = (child: Node) =>
    child.type === 'JSXText' ||
    child.type === 'JSXExpressionContainer' ||
    (child.type === 'JSXElement' && INLINE_ELEMENTS.has(jsxElementName(child) ?? ''))
  if (!children.every(inline)) return undefined
  const text = (last.value as string).trim().replace(/\s+/g, ' ')
  const lastWord = text.split(/\s+/).at(-1) ?? ''
  if (/[/\\]|\w\.\w|^\d+\.$/.test(lastWord)) return undefined
  return text
}

/** A period that closes the text: not an ellipsis's last dot, nor an abbreviation's. */
function endsInPeriod(text: string): boolean {
  const trimmed = text.trimEnd()
  return /(?<!\.)\.$/.test(trimmed) && !/\b(?:e\.g|i\.e|etc|Inc|vs)\.$/.test(trimmed)
}

/**
 * The fixed text a copy value ends with, per outcome: a literal, a template's tail, either side of
 * `??`/`||`, a conditional's branches, or the last segment of a segmented body
 * (`text={['It stops', { text: 'now', bold: true }, '.']}`; an object segment is read as its key).
 */
function copyEnds(node: Node | undefined): string[] {
  const current = unwrap(node)
  if (!current) return []
  if (current.type === 'ConditionalExpression') {
    return [...copyEnds(current.consequent as Node), ...copyEnds(current.alternate as Node)]
  }
  if (current.type === 'LogicalExpression' && current.operator !== '&&') {
    return [...copyEnds(current.left as Node), ...copyEnds(current.right as Node)]
  }
  if (current.type === 'LogicalExpression') return copyEnds(current.right as Node)
  if (current.type === 'JSXExpressionContainer') return copyEnds(current.expression as Node)
  if (current.type === 'ArrayExpression') {
    const last = unwrap((current.elements as Node[]).at(-1))
    return last?.type === 'ObjectExpression' ? [] : copyEnds(last)
  }
  return titleEnds(current)
}

/** The fixed text a copy value starts with, per outcome, as {@link copyEnds} reads it. */
function copyStarts(node: Node | undefined): string[] {
  const current = unwrap(node)
  if (!current) return []
  if (current.type === 'ConditionalExpression') {
    return [...copyStarts(current.consequent as Node), ...copyStarts(current.alternate as Node)]
  }
  if (current.type === 'LogicalExpression' && current.operator !== '&&') {
    return [...copyStarts(current.left as Node), ...copyStarts(current.right as Node)]
  }
  if (current.type === 'LogicalExpression') return copyStarts(current.right as Node)
  return titleStarts(current)
}

/**
 * A function named for the copy it returns: `importErrorMessage`,
 * `workspaceMemberRemovalLockReason`, `statusLabel`, `getDescriptionError` (an inline error).
 * Components (PascalCase) return JSX and are not read; only text is, so a helper building an
 * `Error` adds nothing.
 */
const COPY_HELPER =
  /^[a-z][A-Za-z0-9]*(?:Message|Reason|Label|Text|Hint|Notice|Title|Description|Error)$/

/** A constant map named for the copy its values hold: `IMPORT_ERROR_MESSAGES`, `ROLE_LABELS`. */
const COPY_MAP =
  /^[A-Z][A-Z0-9_]*_(?:MESSAGES?|REASONS?|LABELS?|TEXTS?|HINTS?|NOTICES?|TITLES?|DESCRIPTIONS?)$/

/** The values a function returns: its expression body, or each `return` outside nested functions. */
function returnedValues(fn: Node): Node[] {
  const body = fn.body as Node
  if (body.type !== 'BlockStatement') return [body]
  const values: Node[] = []
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) visit(child)
      return
    }
    const current = node as Node
    if (FUNCTION_NODES.has(current.type)) return
    if (current.type === 'ReturnStatement' && current.argument)
      values.push(current.argument as Node)
    for (const [key, value] of Object.entries(current)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
      visit(value)
    }
  }
  visit(body.body)
  return values
}

/**
 * Copy written once and shown through a name ({@link COPY_HELPER}, {@link COPY_MAP}): what a copy
 * helper returns, and each value of a copy map (an arrow value's expression body included). A
 * value keyed by a one-line copy prop is already read as that prop and is left out. `where` names
 * the helper or the map's key for a finding.
 */
function namedCopy(program: Node): Array<{ where: string; value: Node }> {
  const found: Array<{ where: string; value: Node }> = []
  walk(program, (node) => {
    let name: string | undefined
    let target: Node | undefined
    if (node.type === 'FunctionDeclaration') {
      name = (node.id as Node | null)?.name as string | undefined
      target = node
    } else if (node.type === 'VariableDeclarator' && (node.id as Node).type === 'Identifier') {
      name = (node.id as Node).name as string
      target = unwrap(node.init as Node)
    }
    if (!name || !target) return
    if (COPY_HELPER.test(name) && FUNCTION_NODES.has(target.type)) {
      for (const value of returnedValues(target)) found.push({ where: `${name}()`, value })
    } else if (COPY_MAP.test(name) && target.type === 'ObjectExpression') {
      for (const property of target.properties as Node[]) {
        if (property.type !== 'ObjectProperty') continue
        const key = propertyKeyName(property)
        if (key && ONE_LINE_PROPS.has(key)) continue
        const value = unwrap(property.value as Node)
        if (!value) continue
        const shown =
          value.type === 'ArrowFunctionExpression' && (value.body as Node).type !== 'BlockStatement'
            ? (value.body as Node)
            : value
        found.push({ where: `${name}.${key ?? '[…]'}`, value: shown })
      }
    }
  })
  return found
}

function calleeName(node: Node): string | undefined {
  const callee = node.callee as Node
  return callee.type === 'Identifier' ? (callee.name as string) : undefined
}

/**
 * One-line copy that ends in a period, and an auth, public or error page description that does
 * not. Every UI module is read for the page shells; the one-line sinks (`oneLine`, JSX text
 * included) only in UI modules, hooks and stores outside the public pages, the email templates
 * and the web app metadata.
 */
function findCopyPeriods(file: string, program: Node, oneLine: boolean): Violation[] {
  const violations: Violation[] = []
  const shellProps = new Set<Node>()
  // In a segmented body (a `text` value, or an array holding a string), a `{ text }` segment
  // another segment follows is mid-body: `[{ text: 'It stops.' }, ' Undo']`.
  const midBody = new Set<Node>()
  const segmented = (node: Node) =>
    node.type === 'ArrayExpression' &&
    (node.elements as Node[]).some((element) => stringValue(unwrap(element)) !== undefined)
  const textValue = (node: Node) =>
    node.type === 'JSXAttribute' && jsxAttributeName(node) === 'text'
      ? unwrap((node.value as Node | null)?.expression as Node | undefined)
      : node.type === 'ObjectProperty' && propertyKeyName(node) === 'text'
        ? unwrap(node.value as Node)
        : undefined
  walk(program, (node) => {
    const body = node.type === 'ArrayExpression' && segmented(node) ? node : textValue(node)
    if (body?.type !== 'ArrayExpression') return
    for (const element of (body.elements as Node[]).slice(0, -1)) {
      const segment = unwrap(element)
      const text = segment?.type === 'ObjectExpression' ? hasProperty(segment, 'text') : undefined
      if (text) midBody.add(text)
    }
  })
  const flag = (node: Node, where: string, texts: string[]) => {
    for (const text of texts) {
      if (!endsInPeriod(text)) continue
      violations.push({
        rule: 'copy-period',
        file,
        line: lineOf(node),
        detail: `${where} '${text.trim()}'`,
      })
    }
  }
  if (oneLine) {
    for (const { where, value } of namedCopy(program)) flag(value, where, copyEnds(value))
  }
  walk(program, (node) => {
    if (node.type === 'JSXElement') {
      const name = jsxElementName(node) ?? ''
      const attributes = (node.openingElement as Node).attributes as Node[]
      if (PAGE_DESCRIPTION_SHELLS.has(name)) {
        for (const attribute of attributes) {
          const prop = jsxAttributeName(attribute)
          if (!prop || !PAGE_DESCRIPTION_PROPS.has(prop)) continue
          shellProps.add(attribute)
          for (const text of copyEnds(attribute.value as Node)) {
            if (/[.…]$/.test(text.trimEnd())) continue
            violations.push({
              rule: 'page-description-period',
              file,
              line: lineOf(attribute),
              detail: `${name} ${prop} '${text.trim()}'`,
            })
          }
        }
      }
      if (!oneLine) return
      if (ONE_LINE_ELEMENTS.has(name)) {
        flag(node, name, [ownText(node)])
        return
      }
      const text = jsxTextEnd(node)
      if (text) flag(node, `<${name}> text`, [text])
      return
    }
    if (!oneLine) return
    if (node.type === 'JSXAttribute') {
      const prop = jsxAttributeName(node)
      if (prop && isOneLineProp(prop) && !shellProps.has(node)) {
        flag(node, prop, copyEnds(node.value as Node))
      }
    } else if (node.type === 'VariableDeclarator') {
      const id = node.id as Node
      if (id.type === 'Identifier' && namedOneLine(id.name as string, true, node.init as Node)) {
        flag(node, id.name as string, copyEnds(node.init as Node))
      }
    } else if (node.type === 'ObjectProperty') {
      const prop = propertyKeyName(node)
      const named = prop && namedOneLine(prop, false, node.value as Node)
      if (prop && (ONE_LINE_PROPS.has(prop) || named) && !midBody.has(node)) {
        flag(node, prop, copyEnds(node.value as Node))
      }
    } else if (node.type === 'CallExpression') {
      const name = calleeName(node)
      const args = node.arguments as Node[]
      if (name === 'getUserFacingErrorMessage' || name === 'getErrorMessage') {
        flag(node, `${name} fallback`, copyEnds(args[1]))
      } else if (name && /^set[A-Z]\w*Error$/.test(name)) {
        flag(node, name, copyEnds(args[0]))
      }
    }
  })
  return violations.sort((a, b) => a.line - b.line)
}

/**
 * A `No … found` line returned by a copy helper or held in a copy map ({@link namedCopy}), the
 * same wording `ui-copy` reads in JSX text: a search that matched nothing is `No matching {noun}`.
 */
function findNamedNotFound(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  /** Each outcome's whole text, an interpolation read as `…`: `` `No ${q} found` `` is `No … found`. */
  const texts = (node: Node | undefined): string[] => {
    const current = unwrap(node)
    if (!current) return []
    if (current.type === 'ConditionalExpression') {
      return [...texts(current.consequent as Node), ...texts(current.alternate as Node)]
    }
    if (current.type === 'LogicalExpression') {
      return current.operator === '&&'
        ? texts(current.right as Node)
        : [...texts(current.left as Node), ...texts(current.right as Node)]
    }
    if (current.type === 'StringLiteral') return [current.value as string]
    if (current.type !== 'TemplateLiteral') return []
    return [
      (current.quasis as Node[])
        .map((quasi) => (quasi.value as { cooked: string }).cooked)
        .join('…'),
    ]
  }
  for (const { where, value } of namedCopy(program)) {
    for (const text of texts(value)) {
      if (!/^No .+ found\b/.test(text)) continue
      violations.push({
        rule: 'ui-copy',
        file,
        line: lineOf(value),
        detail: `${where} '${text.trim()}' → No matching {noun}`,
      })
    }
  }
  return violations
}

/** The class `new Error(…)`, `new TypeError(…)`, `new ApiClientError(…)` or one of ours names. */
function errorClassName(node: Node): string | undefined {
  if (node.type !== 'NewExpression') return undefined
  const callee = unwrap(node.callee as Node)
  const name = callee?.type === 'Identifier' ? (callee.name as string) : undefined
  return name && ERROR_CLASS.test(name) ? name : undefined
}

/**
 * The values a message works in beside its own text: a template's interpolations, the non-literal
 * operands of a `+` chain, through either branch of a conditional. A message that is one value
 * alone (`new HttpError(cause.message, status)`) passes it on rather than composing copy.
 */
function interpolations(message: Node | undefined): Node[] {
  const current = unwrap(message)
  if (current?.type === 'TemplateLiteral') return current.expressions as Node[]
  if (current?.type === 'ConditionalExpression') {
    return [
      ...interpolations(current.consequent as Node),
      ...interpolations(current.alternate as Node),
    ]
  }
  if (current?.type !== 'BinaryExpression' || current.operator !== '+') return []
  return [current.left as Node, current.right as Node].flatMap((operand) => {
    const part = unwrap(operand)
    if (part?.type === 'StringLiteral') return []
    return part?.type === 'BinaryExpression' || part?.type === 'TemplateLiteral'
      ? interpolations(part)
      : [operand]
  })
}

/** A wording rule's pattern; `publicPages` holds it on the public pages' sentences too. */
interface WordingPattern {
  pattern: RegExp
  unless?: RegExp
  fix: string
  publicPages?: boolean
}

/**
 * Wording the voice cuts (`sim-ui-copy.md` "Voice"): two clauses joined by a semicolon or a
 * `, so` chain (split them into two sentences), `please`, `in order to`, `lets you`, and a sentence
 * that opens `You can` (but `You can restore …`, a delete confirm's reassurance). Each pattern
 * reads one literal piece, so a template's interpolation is a boundary nothing matches across.
 * The public pages write sentences, so only the joined clauses are read there: `You can close
 * this tab.` is a sentence an auth page may end on.
 */
const VOICE_PATTERNS: WordingPattern[] = [
  {
    pattern: /[A-Za-z)]; [A-Za-z]/,
    // A CSS declaration list (`color: red; width: 2px`), whose semicolons are not prose.
    unless: /[a-z-]+:\s*[^;]+;\s*[a-z-]+:/,
    fix: 'two sentences, no semicolon',
    publicPages: true,
  },
  { pattern: /, so /, fix: "two sentences, no ', so' chain", publicPages: true },
  { pattern: /(?:^|\s)[Pp]lease\b/, fix: "drop 'please'" },
  { pattern: /\bin order to\b/i, fix: "'to'" },
  { pattern: /(?:^|[.?!]\s+)You can (?!restore\b)/, fix: "drop 'You can'" },
  { pattern: /\blets you\b/i, fix: "drop 'lets you'" },
]

/**
 * Every literal piece of a copy value, per outcome: a literal, each chunk of a template, either
 * side of `??`/`||`/`+`, a conditional's branches, each string segment of a segmented body (an
 * object segment's `text` is read as its own `text` key), and a destructured prop's default
 * (`{ text = '…' }`).
 */
function copyPieces(node: Node | undefined): string[] {
  const current = unwrap(node)
  if (!current) return []
  switch (current.type) {
    case 'StringLiteral':
    case 'JSXText':
      return [current.value as string]
    case 'TemplateLiteral':
      return (current.quasis as Node[]).map((quasi) => (quasi.value as { cooked: string }).cooked)
    case 'JSXExpressionContainer':
      return copyPieces(current.expression as Node)
    case 'AssignmentPattern':
      return copyPieces(current.right as Node)
    case 'ConditionalExpression':
      return [...copyPieces(current.consequent as Node), ...copyPieces(current.alternate as Node)]
    case 'LogicalExpression':
      return current.operator === '&&'
        ? copyPieces(current.right as Node)
        : [...copyPieces(current.left as Node), ...copyPieces(current.right as Node)]
    case 'BinaryExpression':
      return current.operator === '+'
        ? [...copyPieces(current.left as Node), ...copyPieces(current.right as Node)]
        : []
    case 'ArrayExpression':
      // An object segment's `text` is a copy key of its own, read where the walk reaches it.
      return (current.elements as Node[]).flatMap((element) => {
        const segment = unwrap(element)
        return segment?.type === 'ObjectExpression' ? [] : copyPieces(segment)
      })
    default:
      return []
  }
}

/**
 * Implementation terms product copy never shows (`sim-ui-copy.md` "Voice"): the names a person
 * sees are the product's (`Assistant`, `Search`, `Admin`), never the code's. `Service principal`
 * (Databricks) and `GitHub Copilot` are third-party product names and stay.
 */
const INTERNAL_TERM_PATTERNS: WordingPattern[] = [
  {
    pattern:
      /\b(?:mothership|(?<!GitHub )copilot|(?<!Service )principals?|use[- ]cases?|seat[- ]class(?:es)?|workspace[- ]keys?|orchestrat\w*|sub-?blocks?|hydrat\w*|payloads?|enums?|uuids?|tag slots?|partial results|loaded options)\b/i,
    fix: 'name what the person sees, not how the code works',
  },
  {
    pattern: /\bexecut(?:e[sd]?|ing|ions?)\b/i,
    // The deploy modal's API tab names the `POST …/execute` call its example runs.
    unless: /^Start execution$/,
    fix: "'run' / 'runs' / 'ran' / 'running'",
  },
]

/**
 * `ui-copy` wording read in every copy sink, copy-named locals included: a domain re-run is
 * `Run again` (`sim-ui-copy.md` "Wording", Retry), never `Re-run` or `Rerun`.
 */
const UI_WORDING_PATTERNS: WordingPattern[] = [
  { pattern: /\bRe-?run\b/i, fix: "'Run again' / 'Run … again'" },
]

/**
 * Product copy that matches a wording rule's patterns, in the sinks `copy-period` reads (copy
 * props and keys, copy-named locals, copy helpers and maps, error fallbacks and setters) plus JSX
 * text and a toast's title. A tooltip's `content` is not read, nor an `aria-label` unless
 * `ariaLabels`. With `errors`, the message of an error the code throws is read too:
 * `getUserFacingErrorMessage` shows it as written. On a public page only the patterns marked
 * `publicPages` are read.
 */
function findCopyWording(
  file: string,
  program: Node,
  rule: 'copy-voice' | 'ui-internal-terms' | 'ui-copy',
  allPatterns: WordingPattern[],
  { publicPage = false, errors = false, ariaLabels = false } = {}
): Violation[] {
  const patterns = publicPage ? allPatterns.filter((p) => p.publicPages) : allPatterns
  const violations: Violation[] = []
  // A plain `toast({ message })`'s title is its `message` key: read once, as the title.
  const toastTitles = new Set<Node>()
  const flag = (node: Node, where: string, value: Node | undefined) => {
    for (const piece of copyPieces(value)) {
      const text = piece.trim()
      for (const { pattern, unless, fix } of patterns) {
        if (!pattern.test(text) || unless?.test(text)) continue
        violations.push({
          rule,
          file,
          line: lineOf(node),
          detail: `${where} '${text}' → ${fix}`,
        })
      }
    }
  }
  for (const { where, value } of namedCopy(program)) flag(value, where, value)
  walk(program, (node) => {
    const toast = toastCall(node)
    if (toast) {
      const title = unwrap(toast.title)
      if (title) toastTitles.add(title)
      flag(node, `${toast.callee} title`, toast.title)
      return
    }
    const errorClass = errors ? errorClassName(node) : undefined
    if (errorClass) {
      flag(node, `new ${errorClass}`, (node.arguments as Node[])[0])
    } else if (node.type === 'JSXText') {
      flag(node, 'JSX text', node)
    } else if (node.type === 'JSXAttribute') {
      const prop = jsxAttributeName(node)
      if (prop && (isOneLineProp(prop) || (ariaLabels && prop === 'aria-label'))) {
        flag(node, prop, node.value as Node)
      }
    } else if (node.type === 'VariableDeclarator') {
      const id = node.id as Node
      if (id.type === 'Identifier' && namedOneLine(id.name as string, true, node.init as Node)) {
        flag(node, id.name as string, node.init as Node)
      }
    } else if (node.type === 'ObjectProperty') {
      const prop = propertyKeyName(node)
      const value = unwrap(node.value as Node)
      const named = prop && namedOneLine(prop, false, value)
      if (prop && (ONE_LINE_PROPS.has(prop) || named) && !(value && toastTitles.has(value))) {
        flag(node, prop, value)
      }
    } else if (node.type === 'CallExpression') {
      const name = calleeName(node)
      const args = node.arguments as Node[]
      if (name === 'getUserFacingErrorMessage' || name === 'getErrorMessage') {
        flag(node, `${name} fallback`, args[1])
      } else if (name && /^set[A-Z]\w*Error$/.test(name)) {
        flag(node, name, args[0])
      }
    }
  })
  return violations.sort((a, b) => a.line - b.line)
}

/** A helper that shows a 4xx body's message or, failing that, the caller's fallback (its second argument). */
const FALLBACK_HELPER = /^(?:getUserFacingErrorMessage|getErrorMessage|describe[A-Z]\w*Error)$/

/**
 * An error fallback that ends `. Try again` (with or without a period): the second argument of
 * `getUserFacingErrorMessage`, `getErrorMessage` or a `describe…Error` helper, or an
 * `errorFallback` prop or key. The fallback is `Couldn't <verb> <noun>` on its own, the same as
 * `ChipConfirmModal`'s default.
 */
function findFallbackRetries(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const flag = (node: Node, where: string, value: Node | undefined) => {
    for (const end of copyEnds(value)) {
      if (/\. Try again\.?$/.test(end.trimEnd())) {
        violations.push({
          rule: 'ui-copy',
          file,
          line: lineOf(node),
          detail: `${where} '${end.trim()}' → Couldn't <verb> <noun>, no '. Try again'`,
        })
      }
    }
  }
  walk(program, (node) => {
    if (node.type === 'CallExpression' && FALLBACK_HELPER.test(calleeName(node) ?? '')) {
      flag(node, `${calleeName(node)} fallback`, (node.arguments as Node[])[1])
    } else if (node.type === 'JSXAttribute' && jsxAttributeName(node) === 'errorFallback') {
      flag(node, 'errorFallback', attributeExpression(node))
    } else if (node.type === 'ObjectProperty' && propertyKeyName(node) === 'errorFallback') {
      flag(node, 'errorFallback', node.value as Node)
    }
  })
  return violations
}

/** An `Error` class a client module throws: `Error`, `TypeError`, `ApiClientError`, ours. */
const ERROR_CLASS = /^(?:[A-Z][A-Za-z0-9]*)?Error$/

/**
 * `new Error(…)` (or another `…Error`) in client code whose message opens `Failed to`, `Could not`
 * or `Unable to`, or ends in a period: `getUserFacingErrorMessage` shows a plain error's message as
 * written, so it is copy. On a public page only the failure wording is read; its copy is sentences.
 */
function findClientErrorCopy(file: string, program: Node, publicPage: boolean): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    const errorClass = errorClassName(node)
    if (!errorClass) return
    const message = (node.arguments as Node[])[0]
    const failure = copyStarts(message).filter((text) => FAILURE_WORDING.test(text))
    const periods = publicPage ? [] : copyEnds(message).filter(endsInPeriod)
    for (const text of [...failure, ...periods]) {
      violations.push({
        rule: 'client-error-copy',
        file,
        line: lineOf(node),
        detail: `new ${errorClass}('${text.trim()}')`,
      })
    }
  })
  return violations
}

const PLURAL_SUFFIXES = new Set(['s', 'es'])
const PLURAL_HELPER = /^(?:plural|pluralize|pluralise)$/

/** `n === 1 ? '' : 's'`, either order, `!==`, `>` and `es` included. */
function isHandRolledPlural(node: Node): boolean {
  const test = unwrap(node.test as Node)
  if (test?.type !== 'BinaryExpression') return false
  const sides = [unwrap(test.left as Node), unwrap(test.right as Node)]
  if (!sides.some((side) => side?.type === 'NumericLiteral' && side.value === 1)) return false
  const branches = [
    stringValue(unwrap(node.consequent as Node)),
    stringValue(unwrap(node.alternate as Node)),
  ]
  return branches.includes('') && branches.some((branch) => branch && PLURAL_SUFFIXES.has(branch))
}

/**
 * `n === 1 ? 'file' : 'files'` on the count `counted` (by source text), or `n !== 1` / `n > 1` with
 * the branches the other way round: both branches one word and the plural built on the singular
 * (`entry`/`entries` too). A verb (`needs`/`need`) or a phrase is left alone: `countLabel` writes a
 * noun. `words` is the text between the count and the choice (`unchanged ` in
 * `{n} unchanged {n === 1 ? 'line' : 'lines'}`), kept in the detail.
 */
function choosesNounOn(node: Node, counted: Node, source: string, words = ''): string | undefined {
  const choice = unwrap(node)
  if (choice?.type !== 'ConditionalExpression') return undefined
  const test = unwrap(choice.test as Node)
  if (test?.type !== 'BinaryExpression' || !['===', '!==', '>'].includes(test.operator as string)) {
    return undefined
  }
  const one = unwrap(test.right as Node)
  if (one?.type !== 'NumericLiteral' || one.value !== 1) return undefined
  if (textOf(test.left as Node, source) !== textOf(counted, source)) return undefined
  const [singular, plural] = (
    test.operator === '==='
      ? [choice.consequent, choice.alternate]
      : [choice.alternate, choice.consequent]
  ).map((branch) => stringValue(unwrap(branch as Node)))
  if (!singular || !plural || /\s/.test(singular) || /\s/.test(plural)) return undefined
  if (singular === plural || !plural.startsWith(singular.replace(/y$/, ''))) return undefined
  return `{${textOf(counted, source)}} ${words}{… ? '${singular}' : '${plural}'}`
}

/** The text between a count and the noun chosen on it: a space, or up to two words between spaces. */
const COUNT_GAP = /^ (?:[A-Za-z]+ ){0,2}$/

function textOf(node: Node, source: string): string {
  const inner = unwrap(node) ?? node
  return source.slice(inner.start as number, inner.end as number)
}

/** A count, up to two words, then a noun chosen on that count: in a template or in JSX children. */
function handCountedNouns(node: Node, source: string): string[] {
  const found: string[] = []
  if (node.type === 'TemplateLiteral') {
    const expressions = node.expressions as Node[]
    const quasis = node.quasis as Node[]
    for (let index = 0; index + 1 < expressions.length; index++) {
      const gap = (quasis[index + 1].value as { cooked: string }).cooked
      if (!COUNT_GAP.test(gap)) continue
      const detail = choosesNounOn(expressions[index + 1], expressions[index], source, gap.slice(1))
      if (detail) found.push(detail)
    }
  } else if (node.type === 'JSXElement' || node.type === 'JSXFragment') {
    const children = node.children as Node[]
    for (let index = 0; index + 2 < children.length; index++) {
      const [count, gap, noun] = children.slice(index, index + 3)
      if (count.type !== 'JSXExpressionContainer' || noun.type !== 'JSXExpressionContainer')
        continue
      const space =
        gap.type === 'JSXText'
          ? gap.value
          : gap.type === 'JSXExpressionContainer'
            ? stringValue(gap.expression)
            : undefined
      if (space === undefined || !COUNT_GAP.test(space)) continue
      const detail = choosesNounOn(
        noun.expression as Node,
        count.expression as Node,
        source,
        space.slice(1)
      )
      if (detail) found.push(detail)
    }
  }
  return found
}

/** `logger.info(…)`, `this.logger.warn(…)`, `console.error(…)`: a log line, not copy. */
function isLogCall(node: Node): boolean {
  if (!isCallExpression(node)) return false
  const callee = unwrap(node.callee as Node)
  if (!callee || !isMemberExpression(callee)) return false
  const owner = unwrap(callee.object as Node)
  return /^(?:logger|console)$/.test((owner && boundName(owner)) ?? '')
}

/**
 * Hand-rolled plurals: a function named `plural`/`pluralize` anywhere, and in copy (`copy` set) a
 * `=== 1 ? '' : 's'` suffix, a `noun(s)` or a count with a noun chosen on it, outside a log line.
 */
function findHandRolledCounts(
  file: string,
  program: Node,
  source: string,
  copy: boolean
): Violation[] {
  const violations: Violation[] = []
  const flag = (node: Node, detail: string) =>
    violations.push({ rule: 'count-label', file, line: lineOf(node), detail })
  const logText = new Set<Node>()
  walk(program, (node) => {
    if (isLogCall(node)) walk(node.arguments, (argument) => logText.add(argument))
  })
  walk(program, (node) => {
    const helper =
      node.type === 'FunctionDeclaration' ||
      (node.type === 'VariableDeclarator' &&
        FUNCTION_NODES.has(unwrap(node.init as Node)?.type ?? ''))
    if (helper) {
      const id = node.id as Node | null
      if (id?.type === 'Identifier' && PLURAL_HELPER.test(id.name as string)) {
        flag(node, `${id.name as string}()`)
      }
    }
    if (!copy || logText.has(node)) return
    for (const detail of handCountedNouns(node, source)) flag(node, detail)
    if (node.type === 'ConditionalExpression' && isHandRolledPlural(node)) {
      flag(node, "=== 1 ? '' : 's'")
    } else if (
      node.type === 'StringLiteral' ||
      node.type === 'TemplateElement' ||
      node.type === 'JSXText'
    ) {
      const text =
        node.type === 'TemplateElement'
          ? (node.value as { cooked: string }).cooked
          : (node.value as string)
      for (const match of text.matchAll(/\b([A-Za-z]+)\(s\)/g)) {
        if (match[1].toLowerCase() !== 'http') flag(node, `'${match[0]}'`)
      }
    }
  })
  return violations
}

/** Success-toast wording that reads as a sentence about the item, not `<Noun> <past participle>`. */
const SENTENCE_SUCCESS = /\b(?:is now|are now|has been|have been|was|were|is off)\b/

/**
 * A toast that reports `N of M` but is not a warning (a partial result), and a success toast worded
 * as a sentence (`Sharing is now on`, `Key has been created`).
 */
function findToastShapes(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    const call = toastCall(node)
    if (!call) return
    const title = unwrap(call.title)
    if (call.variant !== 'warning' && title?.type === 'TemplateLiteral') {
      const quasis = (title.quasis as Node[]).slice(1, -1)
      if (quasis.some((quasi) => /^\s*of\s*$/.test((quasi.value as { cooked: string }).cooked))) {
        violations.push({
          rule: 'toast-shape',
          file,
          line: lineOf(node),
          detail: `${call.callee} 'N of M' → toast.warning`,
        })
      }
    }
    if (call.variant !== 'success') return
    const texts =
      title?.type === 'TemplateLiteral'
        ? (title.quasis as Node[]).map((quasi) => (quasi.value as { cooked: string }).cooked)
        : copyEnds(title)
    for (const text of texts) {
      if (SENTENCE_SUCCESS.test(text)) {
        violations.push({
          rule: 'toast-shape',
          file,
          line: lineOf(node),
          detail: `${call.callee} '${text.trim()}' → <Noun> <past participle>`,
        })
      }
    }
  })
  return violations
}

/** Each `const` initializer in the file by its local name (a name bound in several scopes keeps them all). */
function constInitializers(program: Node): Map<string, Node[]> {
  const bindings = new Map<string, Node[]>()
  walk(program, (node) => {
    if (node.type !== 'VariableDeclaration' || node.kind !== 'const') return
    for (const declarator of node.declarations as Node[]) {
      const id = declarator.id as Node
      if (id.type !== 'Identifier' || !declarator.init) continue
      const name = id.name as string
      bindings.set(name, [...(bindings.get(name) ?? []), declarator.init as Node])
    }
  })
  return bindings
}

/**
 * The option objects a toast may receive: the argument itself, each branch of a conditional, or
 * what a local `const` it names holds.
 */
function optionObjects(
  node: Node | undefined,
  bindings: Map<string, Node[]>,
  seen: ReadonlySet<string> = new Set()
): Node[] {
  const current = unwrap(node)
  if (current?.type === 'ObjectExpression') return [current]
  if (current?.type === 'ConditionalExpression') {
    return [
      ...optionObjects(current.consequent as Node, bindings, seen),
      ...optionObjects(current.alternate as Node, bindings, seen),
    ]
  }
  if (current?.type === 'Identifier') {
    const name = current.name as string
    if (seen.has(name)) return []
    const next = new Set(seen).add(name)
    return (bindings.get(name) ?? []).flatMap((init) => optionObjects(init, bindings, next))
  }
  return []
}

/** A toast whose `duration` is a number literal other than `0` (a default retyped, or an unnamed hold). */
function findToastDurations(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const bindings = constInitializers(program)
  walk(program, (node) => {
    const call = toastCall(node)
    if (!call) return
    for (const options of optionObjects(call.optionsArg, bindings)) {
      const duration = unwrap(hasProperty(options, 'duration')?.value as Node | undefined)
      if (duration?.type !== 'NumericLiteral' || duration.value === 0) continue
      violations.push({
        rule: 'toast-duration',
        file,
        line: lineOf(node),
        detail: `${call.callee} duration ${duration.value}`,
      })
    }
  })
  return violations
}

/**
 * A query hook's destructured fields by local name, from the hook call (`const { refetch, isFetching }
 * = useThing()`) or from a variable bound to one (`const q = useThing(); const { refetch } = q`).
 * `source` is the query's identity (the call node, or the variable's name) and `label` how a finding
 * names it.
 */
type QueryFields = Map<string, { source: Node | string; label: string; key: string }>

function destructuredQueryFields(program: Node): QueryFields {
  const callBound = new Set<string>()
  walk(program, (node) => {
    if (node.type !== 'VariableDeclarator') return
    const id = node.id as Node
    const init = unwrap(node.init as Node)
    if (id.type === 'Identifier' && init && isCallExpression(init)) callBound.add(id.name as string)
  })
  const fields: QueryFields = new Map()
  walk(program, (node) => {
    if (node.type !== 'VariableDeclarator') return
    const pattern = node.id as Node
    const init = unwrap(node.init as Node)
    if (pattern.type !== 'ObjectPattern' || !init) return
    let query: { source: Node | string; label: string }
    if (isCallExpression(init)) {
      query = { source: init, label: `${pathOf(init.callee as Node) ?? 'the query'}()` }
    } else if (init.type === 'Identifier' && callBound.has(init.name as string)) {
      query = { source: init.name as string, label: init.name as string }
    } else {
      return
    }
    for (const property of pattern.properties as Node[]) {
      const key = property.type === 'ObjectProperty' ? propertyKeyName(property) : undefined
      const local = unwrap(property.value as Node)
      if (key && local?.type === 'Identifier') fields.set(local.name as string, { ...query, key })
    }
  })
  return fields
}

/**
 * The query a `ResourceLoadError` rebuilds: its `onRetry` only refetches one query (`q.refetch`,
 * `() => void q.refetch()`, or a `refetch` destructured from the query hook or a variable holding it)
 * and its `isRetrying` is that query's `isFetching`. Returns the query as written (`q`, `useThing()`).
 */
function rebuiltQuery(element: Node, fields: QueryFields): string | undefined {
  const value = (name: string) => {
    const attribute = attributeNamed(element, name)
    return (attribute?.value as Node | null | undefined)?.type === 'JSXExpressionContainer'
      ? attributeExpression(attribute)
      : undefined
  }
  let retry = value('onRetry')
  if (retry?.type === 'ArrowFunctionExpression') {
    let body = unwrap(retry.body as Node)
    if (body?.type === 'UnaryExpression' && body.operator === 'void')
      body = unwrap(body.argument as Node)
    if (body?.type !== 'CallExpression' || (body.arguments as Node[]).length > 0) return
    retry = unwrap(body.callee as Node)
  }
  const retrying = value('isRetrying')
  if (retry?.type === 'Identifier' && retrying?.type === 'Identifier') {
    const refetch = fields.get(retry.name as string)
    const fetching = fields.get(retrying.name as string)
    if (refetch?.key !== 'refetch' || fetching?.key !== 'isFetching') return
    if (refetch.source !== fetching.source) return
    return refetch.label
  }
  const retryPath = pathOf(retry)
  const fetchingPath = pathOf(retrying)
  if (!retryPath?.endsWith('.refetch') || !fetchingPath?.endsWith('.isFetching')) return
  const owner = retryPath.slice(0, -'.refetch'.length)
  return fetchingPath === `${owner}.isFetching` ? owner : undefined
}

/**
 * A spinner announced as a status with a screen-reader label and nothing else: an element with a
 * literal `role='status'` whose children are a `Spinner` and an `sr-only` element (`LoadingStatus`).
 */
function isHandRolledLoadingStatus(element: Node): boolean {
  const role = attributeNamed(element, 'role')
  if (!role || jsxAttributeText(role) !== 'status') return false
  const children = (element.children as Node[]).filter(
    (child) => !(child.type === 'JSXText' && !(child.value as string).trim())
  )
  if (children.length !== 2 || children.some((child) => child.type !== 'JSXElement')) return false
  return (
    children.some((child) => jsxElementName(child) === 'Spinner') &&
    children.some((child) => /(?:^|\s)sr-only(?:\s|$)/.test(classNameText(child)))
  )
}

/** The component `hand-rolled-state` points to, which builds its `ResourceLoadError` from the query. */
const QUERY_LOAD_ERROR = 'apps/sim/components/resource-states/query-load-error.tsx'

/** The component `hand-rolled-state` points to for a spinner announced as a status. */
const LOADING_STATUS = 'apps/sim/components/ui/loading-status.tsx'

/** The props that make a `DropdownMenuItem` a command rather than a line of text. */
const MENU_ITEM_ACTIONS = ['onSelect', 'onClick', 'asChild'] as const

/**
 * A menu's empty line drawn as a dimmed item: `<DropdownMenuItem disabled>No workflows yet</…>`.
 * A literal `disabled`, nothing it would do when chosen, and only text (or an expression that
 * renders no element) inside. It reads as a dimmed command, where the empty line is muted text.
 */
function isDisabledTextItem(element: Node): boolean {
  const disabled = attributeNamed(element, 'disabled')
  if (!disabled) return false
  const value = attributeExpression(disabled)
  if (value && !(value.type === 'BooleanLiteral' && value.value === true)) return false
  if (hasSpreadAttribute(element)) return false
  if (MENU_ITEM_ACTIONS.some((name) => attributeNamed(element, name))) return false
  const children = (element.children as Node[]).filter(
    (child) => !(child.type === 'JSXText' && !(child.value as string).trim())
  )
  if (children.length === 0) return false
  return children.every((child) => {
    if (child.type === 'JSXText') return true
    if (child.type !== 'JSXExpressionContainer') return false
    let rendersElement = false
    walk(child.expression, (inner) => {
      if (inner.type === 'JSXElement' || inner.type === 'JSXFragment') rendersElement = true
    })
    return !rendersElement
  })
}

/** The controls an empty line never holds; any element with `onClick` or `href` counts too. */
const EMPTY_LINE_CONTROLS = new Set(['Button', 'Chip', 'ChipLink', 'Link', 'a', 'button'])

/** An `EmptyLine` with a control, link or click handler anywhere inside it. */
function findEmptyLineActions(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement' || jsxElementName(node) !== 'EmptyLine') return
    walk(node.children, (child) => {
      if (child.type !== 'JSXElement') return
      const name = jsxElementName(child)
      if (!name) return
      if (
        EMPTY_LINE_CONTROLS.has(name) ||
        attributeNamed(child, 'onClick') ||
        attributeNamed(child, 'href')
      ) {
        violations.push({
          rule: 'empty-line-action',
          file,
          line: lineOf(child),
          detail: `<EmptyLine> holds <${name}>`,
        })
      }
    })
  })
  return violations
}

/**
 * A hand-built empty line (`<p className='… text-[var(--text-muted)]'>No …</p>`), a
 * `ResourceLoadError` that rebuilds one query's load error by hand ({@link rebuiltQuery}), and a
 * hand-built `LoadingStatus` ({@link isHandRolledLoadingStatus}).
 */
function findHandRolledStates(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const fields = destructuredQueryFields(program)
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (
      (name === 'p' || name === 'div') &&
      /^No /.test(ownText(node)) &&
      classNameText(node).includes('text-[var(--text-muted)]')
    ) {
      violations.push({
        rule: 'hand-rolled-state',
        file,
        line: lineOf(node),
        detail: `<${name}>${ownText(node)}</${name}> → EmptyLine`,
      })
    } else if (name === 'ResourceLoadError') {
      const query = rebuiltQuery(node, fields)
      if (query) {
        violations.push({
          rule: 'hand-rolled-state',
          file,
          line: lineOf(node),
          detail: `ResourceLoadError rebuilt from ${query} → <QueryLoadError query={…}>`,
        })
      }
    } else if (file !== LOADING_STATUS && isHandRolledLoadingStatus(node)) {
      violations.push({
        rule: 'hand-rolled-state',
        file,
        line: lineOf(node),
        detail: "role='status' Spinner + sr-only label → <LoadingStatus inline>",
      })
    } else if (name === 'DropdownMenuItem' && isDisabledTextItem(node)) {
      violations.push({
        rule: 'hand-rolled-state',
        file,
        line: lineOf(node),
        detail: '<DropdownMenuItem disabled> text → <DropdownMenuEmpty>',
      })
    }
  })
  return violations
}

/** Hooks, and a connector's client modules: code whose state a component shows. */
function isClientLogic(path: string, source: string, test: boolean): boolean {
  if (test) return false
  if (path.startsWith('apps/sim/hooks/')) return true
  return path.startsWith('apps/sim/connectors/') && /^['"]use client['"]/.test(source)
}

/** Hooks and stores: code whose state and errors a component shows. */
function isClientState(path: string, test: boolean): boolean {
  return !test && /^apps\/sim\/(?:hooks|stores)\//.test(path)
}

/**
 * Client code: UI modules, hooks, stores, the extension and desktop windows, any other
 * `'use client'` module in `apps/sim`, and an `apps/sim` module that imports `@sim/emcn` (it runs in
 * the browser to drive the UI).
 */
function isClientCode(f: {
  path: string
  source: string
  test: boolean
  ui: boolean
  shell: boolean
  inSim: boolean
}): boolean {
  return (
    f.ui ||
    isClientState(f.path, f.test) ||
    (f.shell && !f.test) ||
    (f.inSim && !f.test && /^['"]use client['"]|from '@sim\/emcn'/m.test(f.source))
  )
}

/**
 * Modules whose strings are product copy: the app's UI and client state, plus the extension and
 * desktop shells' own windows, which show the same voice to the same people.
 */
function isProductCopy(f: { path: string; test: boolean; ui: boolean; shell: boolean }): boolean {
  return f.ui || isClientState(f.path, f.test) || (f.shell && !f.test)
}

/** A field title or label that marks the field optional in its own text, with or without a hint inside. */
const OPTIONAL_MARKER = /\(optional\b[^)]*\)/i

/** Props and keys that title a field. */
const FIELD_TITLE_PROPS = new Set(['title', 'label'])

function findOptionalMarkers(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    const value =
      node.type === 'JSXAttribute' && FIELD_TITLE_PROPS.has(jsxAttributeName(node) ?? '')
        ? attributeExpression(node)
        : node.type === 'ObjectProperty' && FIELD_TITLE_PROPS.has(propertyKeyName(node) ?? '')
          ? (node.value as Node)
          : undefined
    for (const text of copyEnds(value)) {
      if (OPTIONAL_MARKER.test(text)) {
        violations.push({ rule: 'optional-marker', file, line: lineOf(node), detail: text })
      }
    }
  })
  return violations
}

/**
 * The text after a count in a hand-written picker summary: ` selected` or ` servers selected`. A
 * verb ending in `s` is no plural noun: `${name} is selected` is a sentence about one item.
 */
const COUNT_SELECTED = /^\s+(?:(?!(?:is|was|has)\s)[a-z]+s\s+)?selected\s*$/
/** The same tail with a plural noun, which no selection bar writes: ` servers selected`. */
const COUNT_NOUN_SELECTED = /^\s+(?!(?:is|was|has)\s)[a-z]+s\s+selected\s*$/
/** Props and keys that replace a picker's trigger text. */
const TRIGGER_TEXT_PROPS = new Set(['overlayContent', 'overlayLabel', 'displayLabel'])

/** Each `${count} selected` tail (template or JSX) under `node`, as the text that follows the count. */
function countSelectedTails(node: Node | undefined): Array<{ node: Node; text: string }> {
  const tails: Array<{ node: Node; text: string }> = []
  walk(node, (inner) => {
    if (inner.type === 'TemplateLiteral') {
      const quasis = inner.quasis as Node[]
      for (const quasi of quasis.slice(1)) {
        const text = (quasi.value as { cooked: string }).cooked
        if (COUNT_SELECTED.test(text)) tails.push({ node: inner, text })
      }
    } else if (inner.type === 'JSXElement' || inner.type === 'JSXFragment') {
      const children = inner.children as Node[]
      children.forEach((child, index) => {
        if (index === 0 || children[index - 1].type !== 'JSXExpressionContainer') return
        if (child.type === 'JSXText' && COUNT_SELECTED.test(child.value as string)) {
          tails.push({ node: inner, text: (child.value as string).trim() })
        }
      })
    }
  })
  return tails
}

/** Nodes other than functions that scope the `let`/`const` declared in them. */
const BLOCK_SCOPES = new Set([
  'Program',
  'BlockStatement',
  'StaticBlock',
  'SwitchStatement',
  'CatchClause',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
])

/** Every name a binding pattern (`x`, `{ a, b: [c] }`, `...rest`, `x = 1`) declares. */
function patternNames(pattern: Node | null | undefined, names: string[] = []): string[] {
  if (!pattern) return names
  if (pattern.type === 'Identifier') names.push(pattern.name as string)
  else if (pattern.type === 'ObjectPattern') {
    for (const property of pattern.properties as Node[]) {
      patternNames(property.type === 'RestElement' ? property : (property.value as Node), names)
    }
  } else if (pattern.type === 'ArrayPattern') {
    for (const element of pattern.elements as Array<Node | null>) patternNames(element, names)
  } else if (pattern.type === 'AssignmentPattern') patternNames(pattern.left as Node, names)
  else if (pattern.type === 'RestElement') patternNames(pattern.argument as Node, names)
  else if (pattern.type === 'TSParameterProperty') patternNames(pattern.parameter as Node, names)
  return names
}

/**
 * The names `scope` declares itself, each mapped to its initializer when it is a plain
 * `const x = …` and to `undefined` when the value is unknown (a parameter, a destructured name).
 */
function scopeBindings(scope: Node): Map<string, Node | undefined> {
  const bindings = new Map<string, Node | undefined>()
  const declare = (statement: Node | null | undefined) => {
    const declaration =
      statement?.type === 'ExportNamedDeclaration' || statement?.type === 'ExportDefaultDeclaration'
        ? (statement.declaration as Node | null)
        : statement
    if (declaration?.type === 'VariableDeclaration') {
      for (const declarator of declaration.declarations as Node[]) {
        const id = declarator.id as Node
        if (id.type === 'Identifier') {
          bindings.set(id.name as string, (declarator.init as Node | null) ?? undefined)
        } else {
          for (const name of patternNames(id)) bindings.set(name, undefined)
        }
      }
    } else if (
      (declaration?.type === 'FunctionDeclaration' || declaration?.type === 'ClassDeclaration') &&
      declaration.id
    ) {
      bindings.set((declaration.id as Node).name as string, undefined)
    }
  }
  if (FUNCTION_NODES.has(scope.type)) {
    for (const param of scope.params as Node[]) {
      for (const name of patternNames(param)) bindings.set(name, undefined)
    }
  } else if (scope.type === 'CatchClause') {
    for (const name of patternNames(scope.param as Node | null)) bindings.set(name, undefined)
  } else if (scope.type === 'ForStatement') declare(scope.init as Node | null)
  else if (scope.type === 'ForInStatement' || scope.type === 'ForOfStatement') {
    declare(scope.left as Node)
  } else if (scope.type === 'SwitchStatement') {
    for (const branch of scope.cases as Node[])
      for (const statement of branch.consequent as Node[]) declare(statement)
  } else {
    for (const statement of scope.body as Node[]) declare(statement)
  }
  return bindings
}

/**
 * {@link walk} that also hands `visit` a lookup resolving a name to the initializer of its
 * nearest enclosing declaration, so a local shadowed in an inner scope resolves to the inner one.
 */
function walkWithScopes(
  root: Node,
  visit: (node: Node, resolve: (name: string) => Node | undefined) => void
): void {
  const chain: Array<Map<string, Node | undefined>> = []
  const resolve = (name: string) => {
    for (let depth = chain.length - 1; depth >= 0; depth--) {
      if (chain[depth].has(name)) return chain[depth].get(name)
    }
    return undefined
  }
  const step = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) step(child)
      return
    }
    const current = node as Node
    const typed = typeof current.type === 'string'
    const opens = typed && (BLOCK_SCOPES.has(current.type) || FUNCTION_NODES.has(current.type))
    if (opens) chain.push(scopeBindings(current))
    if (typed) visit(current, resolve)
    for (const [key, value] of Object.entries(current)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
      step(value)
    }
    if (opens) chain.pop()
  }
  step(root)
}

/** Hand-written picker trigger summaries; see `selection-summary` above. */
function findSelectionSummaries(file: string, program: Node): Violation[] {
  const flagged = new Set<Node>()
  const violations: Violation[] = []
  const flag = ({ node, text }: { node: Node; text: string }) => {
    if (flagged.has(node)) return
    flagged.add(node)
    violations.push({
      rule: 'selection-summary',
      file,
      line: lineOf(node),
      detail: `<n> ${text.trim()}`,
    })
  }
  walkWithScopes(program, (node, resolve) => {
    const value =
      node.type === 'JSXAttribute' && TRIGGER_TEXT_PROPS.has(jsxAttributeName(node) ?? '')
        ? attributeExpression(node)
        : node.type === 'ObjectProperty' && TRIGGER_TEXT_PROPS.has(propertyKeyName(node) ?? '')
          ? (node.value as Node)
          : undefined
    if (!value) return
    const named = value.type === 'Identifier' ? resolve(value.name as string) : undefined
    for (const tail of countSelectedTails(named ?? value)) flag(tail)
  })
  for (const tail of countSelectedTails(program)) {
    if (COUNT_NOUN_SELECTED.test(tail.text)) flag(tail)
  }
  return violations.sort((a, b) => a.line - b.line)
}

/** The module that holds the required-field marker's one rendering. */
const REQUIRED_MARK_MODULE = 'packages/emcn/src/components/label/label.tsx'

/** An element whose only content is a `*`, written as JSX text or a string child. */
function isAsteriskElement(node: Node): boolean {
  const children = (node.children as Node[]).filter(
    (child) => child.type !== 'JSXText' || (child.value as string).trim() !== ''
  )
  if (children.length !== 1) return false
  const [child] = children
  if (child.type === 'JSXText') return (child.value as string).trim() === '*'
  if (child.type !== 'JSXExpressionContainer') return false
  return stringValue(unwrap(child.expression as Node))?.trim() === '*'
}

/** A hand-rolled required-field `*`: every one renders through emcn `Label`'s `required`. */
function findRequiredMarks(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement' || !isAsteriskElement(node)) return
    violations.push({ rule: 'required-mark', file, line: lineOf(node), detail: '*' })
  })
  return violations
}

/** The reason every control paused by a change in flight gives. */
const BUSY_REASON = 'Wait for the current change to finish'
/** The module that holds the busy reason's one definition. */
const BUSY_REASON_MODULE = 'packages/emcn/src/components/chip-modal/chip-modal.tsx'
/** The name of the busy reason's one definition. */
const BUSY_REASON_NAME = 'BUSY_DISABLED_REASON'

/** The busy reason written anywhere but its one definition, emcn's `BUSY_DISABLED_REASON`. */
function findBusyReasonLiterals(file: string, program: Node): Violation[] {
  const definitions = new Set<Node>()
  for (const statement of file === BUSY_REASON_MODULE ? (program.body as Node[]) : []) {
    const declaration = statement.declaration as Node | undefined
    if (statement.type !== 'ExportNamedDeclaration' || declaration?.type !== 'VariableDeclaration')
      continue
    if (declaration.kind !== 'const') continue
    for (const declarator of declaration.declarations as Node[]) {
      const id = declarator.id as Node | undefined
      const init = unwrap(declarator.init as Node)
      if (id?.type === 'Identifier' && id.name === BUSY_REASON_NAME && init) definitions.add(init)
    }
  }
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'StringLiteral' && node.type !== 'TemplateLiteral') return
    if (stringValue(node) !== BUSY_REASON || definitions.has(node)) return
    violations.push({ rule: 'busy-reason-literal', file, line: lineOf(node), detail: BUSY_REASON })
  })
  return violations
}

const CHECKS: Array<Check<CopyRule>> = [
  {
    wants: (f) => isProductCopy(f) && /\.(?:['"`]|\s*<\/|\$\{)|description|subtitle/.test(f.source),
    find: (f, program) =>
      findCopyPeriods(
        f.path,
        program,
        isProductCopy(f) &&
          !isPublicPage(f.path, f.source) &&
          !METADATA_MODULE.test(f.path) &&
          !f.path.startsWith(EMAIL_TEMPLATES)
      ),
  },
  {
    wants: (f) =>
      isProductCopy(f) &&
      !METADATA_MODULE.test(f.path) &&
      !f.path.startsWith(EMAIL_TEMPLATES) &&
      /; |, so |[Pp]lease\b|in order to|You can |lets you/i.test(f.source),
    find: (f, program) =>
      findCopyWording(f.path, program, 'copy-voice', VOICE_PATTERNS, {
        publicPage: isPublicPage(f.path, f.source),
        errors: true,
      }),
  },
  {
    wants: (f) =>
      (isProductCopy(f) || f.chrome) &&
      !f.path.startsWith(EMAIL_TEMPLATES) &&
      INTERNAL_TERM_PATTERNS.some(({ pattern }) => pattern.test(f.source)),
    find: (f, program) =>
      findCopyWording(f.path, program, 'ui-internal-terms', INTERNAL_TERM_PATTERNS, {
        ariaLabels: true,
      }),
  },
  {
    wants: (f) => isClientCode(f) && /Error\(/.test(f.source),
    find: (f, program) => findClientErrorCopy(f.path, program, isPublicPage(f.path, f.source)),
  },
  {
    wants: (f) =>
      f.inSim &&
      !f.test &&
      !f.path.startsWith(EMAIL_TEMPLATES) &&
      (/\bplural(?:i[sz]e)?\b/.test(f.source) ||
        ((f.ui || isClientState(f.path, f.test)) &&
          /\(s\)|['"`]e?s['"`]|(?:[!=]==|>) 1 \?/.test(f.source))),
    find: (f, program) =>
      findHandRolledCounts(f.path, program, f.source, f.ui || isClientState(f.path, f.test)),
  },
  {
    wants: (f) => f.inSim && !f.test && /\btoast(?:Error)?\b/.test(f.source),
    find: (f, program) => findToastShapes(f.path, program),
  },
  {
    wants: (f) => !f.test && /\btoast(?:Error)?\b/.test(f.source) && f.source.includes('duration'),
    find: (f, program) => findToastDurations(f.path, program),
  },
  {
    wants: (f) => f.chrome && f.tsx && f.source.includes('<EmptyLine'),
    find: (f, program) => findEmptyLineActions(f.path, program),
  },
  {
    wants: (f) =>
      f.ui &&
      f.path !== QUERY_LOAD_ERROR &&
      /ResourceLoadError|text-\[var\(--text-muted\)\]|sr-only|<DropdownMenuItem/.test(f.source),
    find: (f, program) => findHandRolledStates(f.path, program),
  },
  {
    wants: (f) =>
      (f.inSim && !f.test && !f.api && /\btoast(?:Error)?\b/.test(f.source)) ||
      (f.ui &&
        (/Failed to |Could not |Unable to |[Pp]laceholder|Copied!|Create |title|Select (?:an?|the) |No .+ found|will be|![\s'"`<]|Are you sure|\bSee [a-z]|Go back|Back to |(?:Create|Add) new/.test(
          f.source
        ) ||
          /successfully|no longer (?:available|exists)/i.test(f.source))),
    find: (f, program) => findUiCopy(f.path, program, f.ui, isPublicPage(f.path, f.source)),
  },
  {
    wants: (f) => (f.ui || isClientState(f.path, f.test)) && /No .+ found/.test(f.source),
    find: (f, program) => findNamedNotFound(f.path, program),
  },
  {
    wants: (f) =>
      (f.ui || isClientState(f.path, f.test)) &&
      !isPublicPage(f.path, f.source) &&
      f.source.includes('. Try again'),
    find: (f, program) => findFallbackRetries(f.path, program),
  },
  {
    wants: (f) =>
      isProductCopy(f) &&
      !f.path.startsWith(EMAIL_TEMPLATES) &&
      UI_WORDING_PATTERNS.some(({ pattern }) => pattern.test(f.source)),
    find: (f, program) =>
      findCopyWording(f.path, program, 'ui-copy', UI_WORDING_PATTERNS, { ariaLabels: true }),
  },
  {
    wants: (f) =>
      f.inSim &&
      !f.test &&
      f.source.includes('OrchestrationError') &&
      MISSING_ITEM_WORDING.test(f.source),
    find: (f, program) => findOrchestrationMissingWording(f.path, program, f.ui),
  },
  {
    wants: (f) =>
      (f.inSim || f.shell) &&
      !f.test &&
      /Couldn(?:\\?'|&apos;|&#0*39;|&#x0*27;)t /i.test(f.source) &&
      !isPublicPage(f.path, f.source),
    find: (f, program) => findFailureArticles(f.path, program),
  },
  {
    wants: (f) =>
      f.inSim &&
      !f.test &&
      f.path !== ERROR_TOAST_HELPER &&
      /getUserFacingErrorMessage|\.message\b/.test(f.source),
    find: (f, program) => findHandRolledErrorToasts(f.path, program),
  },
  {
    wants: (f) => !f.test && /\btoast(?:\.(?:info|success))?\(/.test(f.source),
    find: (f, program) => findDescribedPlainToasts(f.path, program),
  },
  {
    wants: (f) =>
      // The auth pages word their own errors, as sentences.
      (f.ui || isClientLogic(f.path, f.source, f.test)) &&
      !f.path.startsWith('apps/sim/app/(auth)/') &&
      /getErrorMessage|\.message\b/.test(f.source),
    find: (f, program) => findRawErrorText(f.path, program),
  },
  {
    wants: (f) => (f.chrome || f.styled) && f.source.includes('...'),
    find: (f, program) => findAsciiEllipses(f.path, program),
  },
  {
    wants: (f) =>
      (f.chrome || f.styled) &&
      /[\u2018\u2019]|\\u201[89]|&[lr]squo;|&#(?:821[67]|x201[89]);/i.test(f.source),
    find: (f, program) => findCurlyApostrophes(f.path, program),
  },
  {
    wants: (f) => (f.chrome || f.styled) && f.source.includes('pendingLabel'),
    find: (f, program) => findPendingLabels(f.path, program),
  },
  {
    wants: (f) => !f.test && COLUMNS_FILE.test(f.path),
    find: (f, program) => findColumnHeaders(f.path, program),
  },
  {
    wants: (f) =>
      f.ui &&
      /toLocale(?:Date|Time)?String|Intl\.(?:DateTimeFormat|NumberFormat|RelativeTimeFormat)|['"]date-fns/.test(
        f.source
      ),
    find: (f, program) => findLocaleFormatting(f.path, program),
  },
  {
    // Shared and shell UI may pass an explicit locale, but never format in the host's.
    wants: (f) =>
      !f.ui && (f.chrome || f.styled) && /toLocale(?:Date|Time)?String\(\s*\)/.test(f.source),
    find: (f, program) => findLocaleFormatting(f.path, program, { hostLocaleOnly: true }),
  },
  {
    wants: (f) => f.ui && !isPublicPage(f.path, f.source) && /\(optional\b/i.test(f.source),
    find: (f, program) => findOptionalMarkers(f.path, program),
  },
  {
    wants: (f) => f.ui && /\bselected\b/.test(f.source),
    find: (f, program) => findSelectionSummaries(f.path, program),
  },
  {
    wants: (f) =>
      f.chrome && f.path !== REQUIRED_MARK_MODULE && /\*\s*(?:['"`]\s*\})?\s*<\//.test(f.source),
    find: (f, program) => findRequiredMarks(f.path, program),
  },
  {
    wants: (f) =>
      (f.inSim || f.path.startsWith('packages/emcn/src/')) &&
      !f.test &&
      f.source.includes(BUSY_REASON),
    find: (f, program) => findBusyReasonLiterals(f.path, program),
  },
]

export const COPY: RuleSet<CopyRule> = { fixes: FIXES, checks: CHECKS }
