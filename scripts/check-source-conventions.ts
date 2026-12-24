#!/usr/bin/env bun
/**
 * Ratchets written source conventions that no other check enforces, file by file, so an agent
 * copying a nearby violation gets a failing check instead of a precedent.
 *
 * - `relative-import` (`.claude/rules/sim-imports.md`): an `apps/sim` module imports, re-exports,
 *   dynamically imports or `require`s a relative path. The one exception is a barrel `index.ts(x)`
 *   re-exporting from inside its own folder, written either as `export { X } from './x'` or as an
 *   import whose every binding the barrel then exports (`export { X }`, or renamed with
 *   `export const Y = X`). A path that leaves the folder (`../x`,
 *   `./../x`), a side-effect import, and an import the barrel keeps for itself are all flagged.
 *   A Mothership contract copy in `lib/mothership/generated/` is exempt: its imports mirror the
 *   worker source it is synced from, except the imports `contracts:sync` rewrites to Sim's own
 *   contract sources, so it cannot use the app's aliases.
 * - `text-size-literal` (`.claude/rules/sim-styling.md` "Tailwind" 3): an `apps/sim` string or
 *   template literal sets type size with `text-[Npx]` where the documented text scale has a token
 *   for that size (`text-[13px]` → `text-control`). The literal also drops the token's line-height.
 *   Sizes the scale does not cover (display headings such as `text-[32px]`) are a design-system
 *   gap, not a rename, so they are not counted. Comments are not code and are not counted.
 * - `static-inline-style` (`sim-styling.md` "Tailwind" 1): a JSX `style={{ … }}` whose every
 *   property is a literal that is not a CSS variable, so the whole object could be classes. A
 *   style with any dynamic value, spread, computed key or custom property is left alone, and so is
 *   a file that renders without the Tailwind stylesheet (react-email templates, `next/og` images).
 * - `api-db-import` (CLAUDE.md "Application Operation Boundary"): a module under `app/api/`
 *   imports a value from `@sim/db`. Surface adapters never query protected data; the query belongs
 *   in an application use case or manager. Type-only imports are allowed.
 * - `bare-route-handler` (CLAUDE.md "API Contracts and Routes"): an `app/api/**` `route.ts` HTTP
 *   verb export is a handler body written in the route file — a function declaration, a function
 *   expression, an async or block-bodied arrow, or an expression arrow that does not delegate to a
 *   wrapped handler — directly or through a local alias. Allowed: the result of a call (a route
 *   builder, `withRouteHandler`, or a factory that composes them in another module), an alias or
 *   member of such a result, and a synchronous expression arrow that delegates to one, such as
 *   `(req, ctx) => withSpan(…, () => handler(req, ctx))`. Whether a factory in another module
 *   applies `withRouteHandler` is that module's concern; this rule only sees the route file.
 * - `log-message-tag` (CLAUDE.md "Logging"): a `@sim/logger` message opens with an interpolated tag
 *   (`[${requestId}] Started`, also after static tags such as `[Cascade] [${id}]`) or interpolates a
 *   request id anywhere (`Polling failed (${requestId})`). Correlation ids belong in metadata, where
 *   queries can filter on them, and a message whose text varies per request cannot be grouped. The
 *   request context already stamps `requestId` on every line inside `withRouteHandler` and the
 *   background tasks that bind one; elsewhere pass it as a field. A bracketed list mid-message
 *   (`columns [${ids.join(', ')}]`) is not a tag. Unlike the rules above, this one covers every
 *   `apps/*` and `packages/*` module that imports `@sim/logger`, not only `apps/sim`.
 * - `lru-cache-ceiling` (`.claude/rules/sim-caching.md`): a `new LRUCache(…)` in any `apps/*` or
 *   `packages/*` module whose options object does not set `max` or `maxSize` as its own literal
 *   key. `ttl` alone does not bound memory: an expired entry lingers until its key is touched or a
 *   ceiling evicts it. Options passed as a variable or only through a spread cannot be shown to
 *   carry a ceiling, so they count too.
 * - `v2-raw-response` (`.agents/skills/v2-api-conventions`): a module under `app/api/v2/` builds a
 *   response with `NextResponse.json(…)`, `Response.json(…)` or `new NextResponse(…)`. The helpers
 *   in `app/api/v2/lib/response.ts` (`v2Data`, `v2Error`, `v2NoContent`, …) are the only things
 *   that build a v2 response, because they also set the `Cache-Control: private, no-store` every
 *   authed per-caller v2 response needs and give errors their one envelope. That file is exempt.
 *   A streamed body (`new Response(stream, …)`) is not a JSON envelope and is not counted.
 * - `non-barrel-reexport` (`.claude/rules/sim-imports.md` "No Re-exports"): an `apps/sim` module
 *   that is not a barrel `index.ts(x)` re-exports with `export … from '…'` or `export * from`.
 *   A second name for a symbol lets callers import it from a file that does not declare it, so
 *   import it from where it is declared instead.
 * - `route-audit` (CLAUDE.md "Application Operation Boundary"): a module under `app/api/` (a
 *   `route.ts` or a helper beside it) calls `recordAudit(…)`. Semantic audit belongs to the
 *   application use case that performs the mutation, so every surface (internal API, v2, Copilot)
 *   records it the same way.
 * - `ascii-ellipsis` (`.claude/rules/sim-ui-copy.md`): a string, template or JSX text literal in an
 *   `apps/sim` UI module (`app/` outside `app/api/`, `components/`, `ee/` outside a feature's server
 *   folders) writes three dots where the copy means `…`: dots that trail a word (`Loading...`) or
 *   open an interpolation. Dots that run into a name or a bracket (`...rest`, `[...a]`)
 *   are spread or rest syntax, and dots inside a sample's quotes, brackets, path or token (`"..."`,
 *   `{ ... }`, `https://...`) are placeholders; neither is counted.
 * - `workspace-query-fanout` (`.claude/rules/sim-react-performance.md` "One request per org, not per
 *   workspace"): an `apps/sim` module calls `useQueries` or `useSuspenseQueries` with `queries`
 *   mapped inline over a workspace roster (`workspaces`, `(workspaceIds ?? [])`,
 *   `orgWorkspaces.filter(…)`), so it sends one request per workspace. The rule keys on the list's
 *   name, so a picked subset named that way counts too; a hoisted array, or a workspace-id list
 *   named otherwise, is left to review.
 * - `inline-props` (`.claude/rules/sim-components.md`, `sim-hooks.md` "Props interface required"):
 *   an `apps/sim` component (a PascalCase function in a `.tsx` file) or hook (`use*`) types its
 *   first parameter with an inline object type (`({ id }: { id: string })`) instead of a named
 *   `…Props` interface or type. Review bots flag every new one, so it fails here first.
 *
 * The design-system rules below cover the app's UI modules (the `ascii-ellipsis` scope); the
 * chrome rules `native-title` and `icon-only-label` also cover `packages/emcn/src`. The styling
 * rules (`text-size-literal`, `static-inline-style`, `raw-colour`, `size-shorthand`,
 * `overlay-z-index`, `native-title`, `icon-only-label`, `hover-reveal`, `hover-scale`,
 * `arbitrary-radius-shadow`) also cover the browser extension (`apps/extension/src`) and the
 * desktop app's own windows (`apps/desktop/src/renderer`), which import the app's stylesheet and
 * draw on the same tokens.
 * - `raw-colour` (`sim-styling.md` "Never", "Color Tokens"): a class token whose arbitrary value
 *   holds a raw colour (`bg-[#fff]`, `shadow-[0_1px_rgba(…)]`, `[color:#000]`) or that names
 *   Tailwind's stock palette (`text-gray-500`, `ring-blue-500/50`). Colours are tokens; a
 *   genuinely dynamic one (a brand fill) is an inline `style`, which this rule does not read.
 * - `size-shorthand` (`sim-styling.md` "Type, spacing, radii, shadows"): one class string sets
 *   `h-X` and `w-X` to the same value under the same variants; that is `size-X`. `screen` and the
 *   viewport units differ per axis and are not counted.
 * - `overlay-z-index`: a class string with `fixed` stacks with a raw `z-N`; a fixed layer competes
 *   with menus, dialogs and toasts, so it takes a `--z-*` layer token. In-flow `z-10` stacking
 *   inside a component is left alone.
 * - `native-title` (`sim-styling.md` "Never"): a `title=` on a DOM element, or on a `Chip`,
 *   `ChipLink`, `Button` or `Link`, which hand it to theirs. `iframe`, `abbr`, `link`, `style`
 *   and `meta` are exempt: there the attribute is the name or the content.
 * - `hover-reveal` (`sim-styling.md` "States"): `hover-hover:group-hover…:` asks for the
 *   element itself to be hovered too, so a control hidden until its row is hovered never shows.
 *   The reveal is plain `group-hover/x:`.
 * - `hover-scale` (`sim-styling.md` "Tailwind" 4): a hover variant (`hover:`, `hover-hover:`,
 *   `group-hover…:`) that scales or blurs. Hover feedback is a tint, not motion; `active:scale-`
 *   press feedback is not counted.
 * - `arbitrary-radius-shadow` (`sim-styling.md` "Never"): a `rounded-[…]`
 *   or `shadow-[…]` whose value is a literal, not one `var(--…)` or `inherit`. Radii and shadows
 *   are tokens (`rounded-lg`, `rounded-card`, `shadow-kbd`).
 * - `checkbox-row` (`sim-styling.md` "The sanctioned forms"): a `<label>` that wraps a `Checkbox`. The labelled
 *   checkbox row is emcn's `CheckboxRow`, which owns the hit area, hover tint and spacing.
 * - `menu-width` (`sim-styling.md` "Never"): a `DropdownMenuContent` whose `className` sets
 *   `w-[…]` or `min-w-[…]`. A wide menu is `width='menu'`; the default fits its rows.
 * - `info-hint` (`sim-ui-copy.md` "Tooltip"): an info icon (`CircleInfo`) inside a tooltip
 *   trigger. Help beside a label is emcn's `<Info>`, or the field's `hint`.
 * - `locale-format` (`sim-ui-copy.md` "Wording"): `.toLocaleString(`, `.toLocaleDateString(`,
 *   `.toLocaleTimeString(`, `new Intl.DateTimeFormat(` or a `date-fns` import in a UI module. Dates,
 *   times and counts go through the shared formatters (`formatDate`, `formatDay`,
 *   `formatRelativeTime`, `formatCount` in `@sim/utils/formatting`; `lib/core/utils/date-display`)
 *   so every surface reads the same.
 *   In emcn and the extension and desktop shells, which may pass an explicit locale, only a
 *   `toLocale*String()` with no arguments counts: it formats in the host's locale, so the server
 *   render and the browser can disagree.
 * - `icon-only-label` (`sim-ui-copy.md` "Tooltip"): a `Button size='icon' | 'icon-sm'` or a
 *   `Chip`/`ChipLink` with `iconOnly` and no `aria-label`/`aria-labelledby`. An element with a
 *   spread may receive its label through it and is not counted.
 * - `toast-error-helper` (`sim-ui-copy.md` "Toast"): `toast.error(…)` whose `description` is
 *   `getUserFacingErrorMessage(error, '')` (what `toastError` does) or a caught error's raw
 *   `error.message` (transport text `toastError` filters out). `lib/api/client/error-toast.ts` is
 *   the helper and is exempt. Covers all of `apps/sim`, hooks included.
 * - `ui-copy` (`sim-ui-copy.md`): an error toast's title (`toastError`, `toast.error`; each branch
 *   of a conditional, a template's head) that does not open `Couldn't `, anywhere in `apps/sim`;
 *   and in UI modules, a copy prop (`title`, `label`, `description`, `fallback`, `disabledReason`,
 *   `placeholder`, `aria-label`, as a JSX attribute or object key) or JSX text that opens
 *   `Failed to` / `Could not` / `Unable to`, a placeholder that opens `Enter `, `Select a `,
 *   `Select an `, `Select the ` or `Choose ` (a picker reads `Select {noun}`), or opens `Search` without being
 *   `Search {noun}…`, a `title` that ends in `?`, and `Copied!`. Also in UI modules: a toast title
 *   (`toast…(`, `toastError(`) that ends in `.`; JSX text that opens `Select a/an/the ` (a
 *   nothing-picked line reads `No {noun} selected`) or reads `No … found` (`No matching {noun}`);
 *   and `will be` in a `ChipConfirmModal`'s `text` (a confirm body is present tense). Product copy
 *   (UI modules outside the email templates) also never ends in `!`, says `successfully`, opens
 *   `Are you sure`, reads `Go back` or `Create new …`/`Add new …` (a create command is `New …`), labels a command `See …` (a copy prop, or the text of a chip, button, link or menu row; it is `View …`), or titles a
 *   confirm `Delete selected` (it names the item or the count), in a copy prop, JSX text or a
 *   toast title.
 * - `clipboard-direct`: an `apps/sim` module (outside `scripts/`) writes with
 *   `navigator.clipboard.writeText`/`write` instead of emcn's `writeTextToClipboard` /
 *   `useCopyToClipboard`, which own the Safari deferred-content path and the fallback. Reading
 *   (`readText`) is not counted.
 * - `native-dialog` (`emcn-components.md`): `window.confirm/alert/prompt(…)` (also through
 *   `globalThis` or `self`), or a bare `confirm(…)`/`alert(…)`/`prompt(…)` in a file that binds no
 *   such name, anywhere in `apps/sim` outside `scripts/`, and in emcn. A mutation named `confirm`
 *   is a local binding and is not counted.
 * - `loading-state` (`sim-styling.md` "The sanctioned forms"; no skeletons): an `animate-pulse`
 *   class, a JSX element whose name ends in `Skeleton`, or a DOM element whose own text opens
 *   `Loading` and is not `sr-only`. Loading is one `LoadingStatus` line or a `Spinner`.
 * - `modal-error` (`emcn-components.md` "ChipModal"): inside a `ChipModal`, `ChipModalBody` or
 *   `ChipConfirmModal` written in the same file, a DOM element with `role='alert'` in error ink
 *   (`text-[var(--text-error)]`). The dialog's error line is `ChipModalError`.
 * - `chip-chrome` (`emcn-components.md` "Chip"): a `Chip`/`ChipLink` (by its imported name)
 *   whose `className` sets a font weight or an outer margin; `m*-auto` aligns it in its row and
 *   is not counted.
 * - `native-control` (`sim-styling.md` "The sanctioned forms"): a JSX `<select>`, or an `<input>`
 *   whose literal `type` is one emcn draws (`checkbox`, `radio`, `date`, `time`, `range`, `color`, …).
 *   emcn's own source implements them and is not in scope.
 * - `hover-open` (`sim-styling.md` "States"): an inline `onMouseEnter`/`onPointerEnter` (or `…Over`)
 *   handler that calls `set…Open(true)`, `setOpen(true)` or `onOpenChange(true)`. Menus and
 *   popovers open on click; a handler declared elsewhere is left to review.
 * - `action-icon` (`sim-ui-copy.md` "Action verbs", the `row-actions` builders): a command whose
 *   visible label and icon are both literal and whose verb has one mark ({@link VERB_ICONS}): a
 *   menu action object (`label` + `icon` beside `onSelect`, `href` or `children`) or an element
 *   whose own text is the label and whose `icon`/`leftIcon` prop or one emcn icon child is the mark.
 *   Icon-only controls are not read.
 * - `destructive-item` (`emcn-components.md` "DropdownMenu"): a `DropdownMenuItem` whose text
 *   opens `Delete`/`Remove` without `variant='destructive'`, or a spread-free menu action object
 *   (`label` beside `onSelect`) reading so without `destructive` or `variant`.
 * - `subview-key-literal` (`sim-settings-pages.md` "Detail sub-views"): a `useSettingsSubview({…})`
 *   call in `apps/sim` whose `idParam` or `createParam` is a string or template literal. The key is
 *   a constant in the feature's `search-params.ts`, so the list, its links and any server read
 *   share one spelling.
 * - `blob-download` (`sim-components.md`): an `apps/sim` module other than
 *   `lib/uploads/client/download.ts` that calls `URL.createObjectURL` and also sets a download on
 *   an anchor (`a.download = …`, or a JSX `download` attribute). `saveBlob` is the one way a blob
 *   becomes a saved file: it attaches the anchor and revokes the URL after the download starts. A
 *   module that only previews an object URL sets no download and is not counted.
 * - `legacy-field` (`emcn-components.md`): an `Input`, `Textarea` or `Combobox` import from
 *   `@sim/emcn` outside the workflow canvas (`w/[workflowId]/`) and its read-only preview
 *   (`w/components/preview/`), in `apps/sim` and the extension and desktop shells. Everywhere else
 *   the field is the chip family (`ChipInput`, `ChipTextarea`, `ChipDropdown`/`ChipCombobox`).
 * - `auth-ui-alias` (`sim-styling.md` "Auth pages"): an `@sim/auth-ui` import bound under another
 *   name (`AuthButton as Chip`), anywhere. The page then reads as emcn: its props are guessed
 *   from the wrong component, and the emcn rules above (`native-title`, `icon-only-label`), which
 *   key on `Chip`, read auth parts as emcn ones.
 *
 * Existing hits are counted per rule and file in `scripts/check-source-conventions.baseline.json`.
 * A file whose count rises, or that gains its first hit, fails. A count that drops also fails until
 * the baseline is rewritten, so the baseline only shrinks and a fix cannot be spent on a new hit in
 * the same file. Regenerate after removing hits: `bun run scripts/check-source-conventions.ts --update`.
 * A rule added to this file later is admitted once with `--update --init-rule <rule>` (repeat the
 * flag to admit several), which only works while the baseline has no entry for that rule at all.
 *
 * Run: `bun run check:source-conventions`
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '@babel/parser'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE = path.join(ROOT, 'scripts/check-source-conventions.baseline.json')

const RULES = [
  'relative-import',
  'text-size-literal',
  'static-inline-style',
  'api-db-import',
  'bare-route-handler',
  'log-message-tag',
  'lru-cache-ceiling',
  'v2-raw-response',
  'non-barrel-reexport',
  'route-audit',
  'workspace-query-fanout',
  'inline-props',
  'ascii-ellipsis',
  'raw-colour',
  'size-shorthand',
  'overlay-z-index',
  'native-title',
  'icon-only-label',
  'toast-error-helper',
  'ui-copy',
  'clipboard-direct',
  'hover-reveal',
  'hover-scale',
  'arbitrary-radius-shadow',
  'checkbox-row',
  'menu-width',
  'info-hint',
  'locale-format',
  'native-dialog',
  'loading-state',
  'modal-error',
  'chip-chrome',
  'native-control',
  'hover-open',
  'action-icon',
  'destructive-item',
  'subview-key-literal',
  'blob-download',
  'legacy-field',
  'auth-ui-alias',
] as const

export type Rule = (typeof RULES)[number]
type Counts = Record<string, number>
export type Baseline = Partial<Record<Rule, Counts>>
export type CurrentCounts = Record<Rule, Counts>

interface Violation {
  rule: Rule
  file: string
  line: number
  detail: string
}

export interface CountChange {
  rule: Rule
  file: string
  count: number
  allowed: number
}

const HOW_TO_FIX: Record<Rule, string> = {
  'relative-import':
    'Import by absolute path (`@/…` or the `@sim/*` package); only a barrel index.ts may re-export its own folder relatively (.claude/rules/sim-imports.md).',
  'text-size-literal':
    'Replace the literal with the token named on each line; type size is always a named token (.claude/rules/sim-styling.md "Text Scale").',
  'static-inline-style':
    'Every value in this style object is static: replace it with Tailwind classes (on an SVG element, its presentation attribute, e.g. `stopColor=`). Inline `style` is only for a genuinely dynamic value or a CSS variable (.claude/rules/sim-styling.md "Tailwind" 1).',
  'api-db-import':
    'Move the query into an application use case or manager and call it from the route; surface adapters never query protected data (CLAUDE.md "Application Operation Boundary"). Type-only imports are fine.',
  'bare-route-handler':
    'Export the verb as the result of a shared route builder (`defineInternalJsonRoute`, `defineV2JsonRoute`, …) or `withRouteHandler`, never a bare handler function (CLAUDE.md "API Contracts and Routes").',
  'log-message-tag':
    'Keep the message static and move the id into metadata: `logger.info(\'Started\', { requestId })`. Inside `withRouteHandler`, a `generateRequestId()` id is already on every line, so drop it (CLAUDE.md "Logging").',
  'lru-cache-ceiling':
    'Set `max` (or `maxSize` with `sizeCalculation`) as a literal key of the options object; `ttl` alone does not bound memory (.claude/rules/sim-caching.md).',
  'v2-raw-response':
    'Return a helper from `@/app/api/v2/lib/response` (`v2Data`, `v2Error`, `v2NoContent`, …), or let the v2 route builder render the body; add a helper there if none fits (.agents/skills/v2-api-conventions).',
  'non-barrel-reexport':
    'Delete the re-export and import the symbol from the module that declares it; only a barrel index.ts re-exports (.claude/rules/sim-imports.md "No Re-exports").',
  'route-audit':
    'Record the audit from the application use case the route calls: its `projectAudit` returns the entries from the committed result (`migrate-application-operation` skill). Surface adapters never record semantic audit (CLAUDE.md "Application Operation Boundary").',
  'ascii-ellipsis':
    'Write the ellipsis character `…` in UI copy, never three dots (.claude/rules/sim-ui-copy.md).',
  'workspace-query-fanout':
    'Read across workspaces with one org-scoped request, or fetch only the picked workspace on intent (.claude/rules/sim-react-performance.md "One request per org, not per workspace").',
  'inline-props':
    'Declare the props as a named interface beside the component or hook (`interface RowProps { … }`, then `function Row({ id }: RowProps)`) (.claude/rules/sim-components.md, sim-hooks.md).',
  'raw-colour':
    'Use a colour token (`text-[var(--text-muted)]`, `bg-[var(--surface-tint)]`, `border-[var(--border)]`, …) from apps/sim/app/_styles/globals.css; a genuinely dynamic colour (a brand fill) goes in `style` (.claude/rules/sim-styling.md "Color Tokens").',
  'size-shorthand':
    'Equal height and width is one `size-*` class: `h-4 w-4` → `size-4`, `h-full w-full` → `size-full` (.claude/rules/sim-styling.md "Type, spacing, radii, shadows").',
  'overlay-z-index':
    'A fixed layer stacks against menus, dialogs and toasts, so it takes a layer token: `z-[var(--z-dropdown)]`, `z-[var(--z-modal)]`, `z-[var(--z-popover)]`, `z-[var(--z-toast)]`, … (.claude/rules/sim-styling.md "Type, spacing, radii, shadows").',
  'native-title':
    'Drop the native `title=` tooltip: a clipped label is `OverflowText`, an icon-only control names itself with `aria-label`, anything else is the emcn `Tooltip` (.claude/rules/sim-styling.md "Never").',
  'icon-only-label':
    'Give the icon-only control an `aria-label`: it is the accessible name and the tooltip the control shows (.claude/rules/sim-ui-copy.md "Tooltip").',
  'toast-error-helper':
    'Call `toastError(title, error)` from `@/lib/api/client/error-toast`; it already puts `getUserFacingErrorMessage(error, \'\')` in the description (.claude/rules/sim-ui-copy.md "Toast").',
  'clipboard-direct':
    'Write through `writeTextToClipboard` (or `useCopyToClipboard`) from `@sim/emcn`, which handles the deferred-content Safari path and the HTTP fallback; for a copy with a toast, `copyWithToast` in `…/components/row-actions` (.claude/rules/sim-ui-copy.md "Toast").',
  'ui-copy':
    "Reword per .claude/rules/sim-ui-copy.md: an error toast's title and every failure read `Couldn't <verb> <noun>` (never `Failed to` / `Could not`); a success reads `<Noun> <past participle>` (never `successfully`, never `!`); a confirm states the consequence (never `Are you sure`) and its title names the item (`deleteTitle`), never `Delete selected`; a way back is `Back`, a look is `View …` and a create command `New …`, never `Go back` / `See …` / `Create new …`; a search placeholder is `Search {noun}…`, a picker's is `Select {noun}` (no article, never `Choose`), and no placeholder says `Enter X`; a title is a statement, not a question; a done label is `Copied`; a toast title has no trailing period; a nothing-picked line reads `No {noun} selected` and a no-match line `No matching {noun}`; a confirm body is present tense (`is deleted`, never `will be deleted`).",
  'hover-reveal':
    'Reveal on the row\'s hover with plain `group-hover/x:` (and `group-focus-within/x:`); `hover-hover:group-hover…` also needs the hidden element itself hovered, so it never shows (.claude/rules/sim-styling.md "States").',
  'hover-scale':
    'Hover feedback is the `--surface-hover` tint with `transition-colors`; drop the hover scale or blur (.claude/rules/sim-styling.md "Tailwind" 4).',
  'arbitrary-radius-shadow':
    'Use a radius or shadow token (`rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-card`, `rounded-2xl`; `shadow-subtle`, `shadow-medium`, `shadow-overlay`, `shadow-kbd`, …), or `rounded-[inherit]` / one `var(--…)` (.claude/rules/sim-styling.md "Type, spacing, radii, shadows").',
  'checkbox-row':
    'Render the labelled checkbox as emcn `CheckboxRow` (`id`, the label as children, `trailing`), which owns the hit area, hover tint and spacing (.claude/rules/sim-styling.md "The sanctioned forms").',
  'menu-width':
    'Size the menu with `width=\'menu\'` (or leave the default, which fits its rows); never an arbitrary `w-[…]`/`min-w-[…]` on `DropdownMenuContent` (.claude/rules/sim-styling.md "Never").',
  'info-hint':
    'Help beside a label is emcn `<Info>{text}</Info>` (or the field\'s `hint`), never a hand-built `Tooltip` around a `CircleInfo` icon (.claude/rules/sim-ui-copy.md "Tooltip").',
  'locale-format':
    'Format through the shared helpers: `formatDate`, `formatDay`, `formatRelativeTime`, `formatDateTime`, `formatCount`, `formatDuration` (`@sim/utils/formatting`) or `@/lib/core/utils/date-display`, never `toLocale*String`, `Intl.DateTimeFormat` or `date-fns` in a component (.claude/rules/sim-ui-copy.md "Wording").',
  'native-dialog':
    "Ask through emcn `ChipConfirmModal` (a confirm), `ChipModal` (a typed answer) or a toast (a notice); the browser's `confirm`/`alert`/`prompt` block the page and ignore the theme (.claude/rules/emcn-components.md).",
  'loading-state':
    'Show loading as one `LoadingStatus` line (`@/components/resource-states`), a `Spinner`, or the shared `ResourceChromeFallback`, never a skeleton or `animate-pulse` placeholder; an unworded busy region keeps its text in `sr-only` (.claude/rules/sim-styling.md "The sanctioned forms").',
  'modal-error':
    "Render the dialog's error with emcn `ChipModalError` (or return the rejected promise from `confirm.onClick` / `primaryAction.onClick`, which shows it above the buttons), never a hand-built `role='alert'` line (.claude/rules/emcn-components.md \"ChipModal\").",
  'chip-chrome':
    "A chip owns its type and spacing: drop the font weight, and space chips with the parent's `gap` (or `edge='start'` to line a bare text chip up with the content edge), never a margin on the chip (.claude/rules/emcn-components.md \"Chip\").",
  'native-control':
    'Use the emcn control: `Checkbox`/`CheckboxRow` for a checkbox, `ChipSwitch` for a choice of a few values, `ChipDropdown` for a select, `ChipDatePicker`/`ChipTimePicker` for a date or time, `Slider` for a range (.claude/rules/sim-styling.md "The sanctioned forms").',
  'hover-open':
    'Open menus, popovers and panels on click (`DropdownMenu`, `Popover`); hover only shows a `Tooltip`. The chat source preview is the one hover card (.claude/rules/sim-styling.md "States").',
  'action-icon':
    'Give the verb its one mark, the one the `…/components/row-actions` builders use: Delete → `Trash`, Rename/Edit → `Pencil`, Copy link → `Link`, Copy/Duplicate → `Duplicate`, Share → `Share`, Open in new tab → `ArrowUpRight`, Download/Export → `Download`, Pin/Unpin → `Pin`/`PinOff`, Move to → `FolderInput`, New folder → `FolderPlus`, Retry → `RefreshCw`, Invite → `UserPlus`, Disconnect → `Unlink`, Upload → `Upload`; or build it with the row-actions builder (.claude/rules/sim-ui-copy.md "Action verbs").',
  'destructive-item':
    'Mark the Delete/Remove row destructive: `variant=\'destructive\'` on a `DropdownMenuItem`, `destructive: true` on a menu action (or build it with `deleteAction(fn, { label })` from `…/components/row-actions`), never a hand-coloured className (.claude/rules/emcn-components.md "DropdownMenu").',
  'subview-key-literal':
    "Declare the URL key once in the feature's `search-params.ts` (`export const toolIdParam = { key: 'custom-tool-id' }`) and pass `idParam: toolIdParam.key`; an existing key keeps its spelling so old links still open (.claude/rules/sim-settings-pages.md \"Detail sub-views\").",
  'blob-download':
    'Save the blob with `saveBlob(blob, fileName)` from `@/lib/uploads/client/download`, which attaches the anchor and revokes the object URL after the download starts; never build the anchor by hand (.claude/rules/sim-components.md).',
  'legacy-field':
    'Use the chip field: `ChipInput` for `Input`, `ChipTextarea` for `Textarea`, `ChipDropdown`/`ChipCombobox` for `Combobox`. The legacy fields are for the workflow canvas only (.claude/rules/emcn-components.md).',
  'auth-ui-alias':
    'Import the `@sim/auth-ui` part under its own name (`AuthButton`, `AuthLinkButton`, …). Aliasing it to an emcn name makes the page read as emcn, so its props and the design-system checks are read against the wrong component (.claude/rules/sim-styling.md "Auth pages").',
}

const HTTP_VERBS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
/** A type-size arbitrary value, alone or behind variants (`md:`, `!`). Colors and vars don't match. */
const TEXT_SIZE_LITERAL = /(?:^|[\s'"`:!{(])text-\[(\d+(?:\.\d+)?)px\]/g
/** The documented scale (`sim-styling.md` "Text Scale"), from the `@theme` block in globals.css. */
const TEXT_SIZE_TOKENS: Record<string, string> = {
  '10': 'text-micro',
  '11': 'text-xs',
  '12': 'text-caption',
  '13': 'text-control',
  '14': 'text-sm',
  '16': 'text-md',
  '18': 'text-lg',
}
/**
 * Three dots that trail a word or open an interpolation: copy. Dots that run into a name or a
 * bracket (`...rest`, `[...a]`), or that sit inside a sample's quotes, brackets, path or token
 * (`"..."`, `{ ... }`, `https://...`, `xoxb-...`), are code and stay ASCII.
 */
const ASCII_ELLIPSIS = /(?<![[{("'/:\-\s.])\.\.\.(?![\w$[{(.\]})"'])/g
/**
 * The modules that render product UI. `app/api/` is the server, and so are an `ee/` feature's
 * `lib/`, `application/`, `api/`, `internal/` and `live/` folders.
 */
const UI_MODULE =
  /^apps\/sim\/(?:app\/(?!api\/)|components\/|ee\/(?![^/]+\/(?:lib|application|api|internal|live)\/))/
/** Imports that mean the file renders without the app stylesheet, so inline style is the only option. */
const NO_TAILWIND_RENDERERS = /^(?:@react-email\/|next\/og$)/
/** Wrappers that leave the wrapped expression's value unchanged. */
const TRANSPARENT_WRAPPERS = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
])

type Node = { type: string; loc?: { start: { line: number } }; [key: string]: unknown }

const LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error'])
/** Names a logger is bound to: `logger`, `log`, `log2`, `routeLogger`, `childLog`, `this.logger`. */
const LOGGER_NAME = /^(?:log|logger|[a-z][A-Za-z0-9]*(?:Log|Logger))\d*$/
/** Helpers that log a message for their caller, handed its logger first: `logFailureOnce`. */
const LOGGING_HELPER = /^log[A-Z]/
/** Message text before its first interpolation that leaves a tag open: `[`, `[Cascade] [`. */
const OPEN_TAG = /^(?:\[[^\]]*\]\s*)*\[$/
const REQUEST_ID_NAMES = new Set(['requestId', 'reqId'])
const FUNCTION_NODES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod',
])

function walk(node: unknown, visit: (node: Node) => void): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  const current = node as Node
  if (typeof current.type === 'string') visit(current)
  for (const [key, value] of Object.entries(current)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
    walk(value, visit)
  }
}

function parseSource(file: string, source: string): Node {
  try {
    return parse(source, {
      sourceType: 'module',
      plugins: [
        'typescript',
        ...(file.endsWith('x') ? (['jsx'] as const) : []),
        'topLevelAwait',
        'decorators',
      ],
      errorRecovery: true,
    }).program as unknown as Node
  } catch (error) {
    throw new Error(`${file}: cannot parse, so its conventions cannot be counted: ${error}`)
  }
}

function lineOf(node: Node): number {
  return node.loc?.start.line ?? 0
}

function unwrap(node: Node | undefined): Node | undefined {
  let current = node
  while (current && TRANSPARENT_WRAPPERS.has(current.type)) current = current.expression as Node
  return current
}

function stringValue(node: unknown): string | undefined {
  const candidate = node as Node | undefined
  if (candidate?.type === 'StringLiteral') return candidate.value as string
  if (candidate?.type === 'TemplateLiteral' && (candidate.expressions as unknown[]).length === 0) {
    return ((candidate.quasis as Node[])[0].value as { cooked: string }).cooked
  }
  return undefined
}

function isRelative(specifier: string | undefined): specifier is string {
  return specifier !== undefined && (specifier.startsWith('./') || specifier.startsWith('../'))
}

/** `./x` and `./a/b` stay inside the importing file's folder; `../x` and `./../x` leave it. */
function staysInFolder(specifier: string): boolean {
  const normalized = path.posix.normalize(specifier)
  return normalized !== '..' && !normalized.startsWith('../')
}

function isBarrel(file: string): boolean {
  return /(?:^|\/)index\.tsx?$/.test(file)
}

/** The specifier of `import('x')` or `require('x')`, in either AST shape Babel produces. */
function dynamicSpecifier(node: Node): string | undefined {
  if (node.type === 'ImportExpression') return stringValue(node.source)
  if (node.type !== 'CallExpression') return undefined
  const callee = node.callee as Node
  const isImportOrRequire =
    callee.type === 'Import' || (callee.type === 'Identifier' && callee.name === 'require')
  return isImportOrRequire ? stringValue((node.arguments as Node[])[0]) : undefined
}

/** The specifier of a static `import`, `import x = require()`, or `export … from`. */
function declarationSpecifier(node: Node): string | undefined {
  if (node.type === 'TSImportEqualsDeclaration') {
    return stringValue((node.moduleReference as Node | undefined)?.expression)
  }
  const isModuleDeclaration =
    node.type === 'ImportDeclaration' ||
    node.type === 'ExportNamedDeclaration' ||
    node.type === 'ExportAllDeclaration'
  return isModuleDeclaration ? stringValue(node.source) : undefined
}

/**
 * Local names a module passes straight through: `export { a, b as c }`, `export default a`, and the
 * renaming alias `export const c = a`.
 */
function exportedLocals(program: Node): Set<string> {
  const names = new Set<string>()
  for (const statement of program.body as Node[]) {
    if (statement.type === 'ExportNamedDeclaration' && !statement.source) {
      for (const specifier of (statement.specifiers as Node[] | undefined) ?? []) {
        const local = specifier.local as Node | undefined
        if (local?.type === 'Identifier') names.add(local.name as string)
      }
      const declaration = statement.declaration as Node | null
      if (declaration?.type === 'VariableDeclaration') {
        for (const declarator of declaration.declarations as Node[]) {
          const init = unwrap(declarator.init as Node | undefined)
          if (init?.type === 'Identifier') names.add(init.name as string)
        }
      }
    }
    if (statement.type === 'ExportDefaultDeclaration') {
      const declaration = statement.declaration as Node
      if (declaration.type === 'Identifier') names.add(declaration.name as string)
    }
  }
  return names
}

/** A barrel line that only passes a sibling module through: the one allowed relative form. */
function isBarrelReExport(node: Node, specifier: string, reExported: Set<string>): boolean {
  if (!staysInFolder(specifier)) return false
  if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') return true
  if (node.type !== 'ImportDeclaration') return false
  const specifiers = node.specifiers as Node[]
  return (
    specifiers.length > 0 &&
    specifiers.every((imported) => reExported.has((imported.local as Node).name as string))
  )
}

/** The specifier of a type-position `import('./x').T`. */
function importTypeSpecifier(node: Node): string | undefined {
  if (node.type !== 'TSImportType') return undefined
  const argument = node.argument as Node
  return stringValue(argument.type === 'TSLiteralType' ? argument.literal : argument)
}

function findRelativeImports(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const reExported = isBarrel(file) ? exportedLocals(program) : undefined
  walk(program, (node) => {
    const declared = declarationSpecifier(node)
    const specifier = declared ?? dynamicSpecifier(node) ?? importTypeSpecifier(node)
    if (!isRelative(specifier)) return
    if (reExported && isBarrelReExport(node, specifier, reExported)) return
    violations.push({ rule: 'relative-import', file, line: lineOf(node), detail: specifier })
  })
  return violations
}

/** Every string and template chunk in the file with its first line; comments are not included. */
function stringChunks(program: Node): Array<{ text: string; line: number }> {
  const chunks: Array<{ text: string; line: number }> = []
  walk(program, (node) => {
    if (node.type === 'StringLiteral') {
      chunks.push({ text: node.value as string, line: lineOf(node) })
    } else if (node.type === 'TemplateElement') {
      chunks.push({ text: (node.value as { raw: string }).raw, line: lineOf(node) })
    }
  })
  return chunks
}

function findTextSizeLiterals(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const match of text.matchAll(TEXT_SIZE_LITERAL)) {
      const size = String(Number(match[1]))
      const token = TEXT_SIZE_TOKENS[size]
      if (!token) continue
      const linesBefore = text.slice(0, match.index).split('\n').length - 1
      violations.push({
        rule: 'text-size-literal',
        file,
        line: line + linesBefore,
        detail: `text-[${match[1]}px] → ${token}`,
      })
    }
  }
  return violations
}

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

/** A value that is the same on every render and is not a CSS variable reference. */
function isStaticNonVariableValue(node: Node): boolean {
  if (node.type === 'NumericLiteral' || node.type === 'BooleanLiteral') return true
  if (
    node.type === 'UnaryExpression' &&
    node.operator === '-' &&
    (node.argument as Node).type === 'NumericLiteral'
  ) {
    return true
  }
  const text = stringValue(node)
  return text !== undefined && !text.includes('var(')
}

function propertyKeyName(property: Node): string | undefined {
  if (property.computed) return undefined
  const key = property.key as Node
  if (key.type === 'Identifier') return key.name as string
  return stringValue(key)
}

function isFullyStaticStyle(object: Node): boolean {
  const properties = object.properties as Node[]
  if (properties.length === 0) return false
  return properties.every((property) => {
    if (property.type !== 'ObjectProperty') return false
    const name = propertyKeyName(property)
    if (name === undefined || name.startsWith('--')) return false
    const value = unwrap(property.value as Node)
    return value !== undefined && isStaticNonVariableValue(value)
  })
}

function findStaticInlineStyles(file: string, program: Node): Violation[] {
  const rendersWithoutTailwind = (program.body as Node[]).some(
    (statement) =>
      statement.type === 'ImportDeclaration' &&
      NO_TAILWIND_RENDERERS.test(stringValue(statement.source) ?? '')
  )
  if (rendersWithoutTailwind) return []
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXAttribute') return
    const name = node.name as Node
    if (name.type !== 'JSXIdentifier' || name.name !== 'style') return
    const value = node.value as Node | null
    if (value?.type !== 'JSXExpressionContainer') return
    const expression = unwrap(value.expression as Node)
    if (expression?.type === 'ObjectExpression' && isFullyStaticStyle(expression)) {
      violations.push({ rule: 'static-inline-style', file, line: lineOf(node), detail: 'style' })
    }
  })
  return violations
}

function isDbModule(specifier: string | undefined): specifier is string {
  return specifier === '@sim/db' || (specifier?.startsWith('@sim/db/') ?? false)
}

function isTypeOnlyDeclaration(node: Node): boolean {
  if (node.importKind === 'type' || node.exportKind === 'type') return true
  const specifiers = (node.specifiers as Node[] | undefined) ?? []
  return (
    specifiers.length > 0 &&
    specifiers.every(
      (specifier) => specifier.importKind === 'type' || specifier.exportKind === 'type'
    )
  )
}

function findApiDbImports(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    const declared = declarationSpecifier(node)
    const specifier = declared ?? dynamicSpecifier(node)
    if (!isDbModule(specifier)) return
    if (declared !== undefined && isTypeOnlyDeclaration(node)) return
    violations.push({ rule: 'api-db-import', file, line: lineOf(node), detail: specifier })
  })
  return violations
}

/** Top-level function declarations and `const`/`let` declarators by name. */
function topLevelBindings(program: Node): Map<string, Node> {
  const bindings = new Map<string, Node>()
  for (const statement of program.body as Node[]) {
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? (statement.declaration as Node | null)
        : statement
    if (declaration?.type === 'FunctionDeclaration' && declaration.id) {
      bindings.set((declaration.id as Node).name as string, declaration)
    }
    if (declaration?.type === 'VariableDeclaration') {
      for (const declarator of declaration.declarations as Node[]) {
        const id = declarator.id as Node
        if (id.type === 'Identifier') bindings.set(id.name as string, declarator)
      }
    }
  }
  return bindings
}

/**
 * Classifies a route verb's value. A handler is `wrapped` when it is the result of a call, or an
 * alias or member of one; `bare` when it is a function written in this file (directly or through
 * an alias); `opaque` when it comes from outside the file (an import), which this rule cannot see.
 */
function classifyHandler(
  value: Node | undefined,
  bindings: Map<string, Node>,
  seen: Set<string> = new Set()
): 'wrapped' | 'bare' | 'opaque' {
  const node = unwrap(value)
  if (!node) return 'opaque'
  switch (node.type) {
    case 'CallExpression':
      return 'wrapped'
    case 'FunctionExpression':
      return 'bare'
    case 'ArrowFunctionExpression':
      if (node.async || (node.body as Node).type === 'BlockStatement') return 'bare'
      return delegatesToWrapped(node.body as Node, bindings, seen) ? 'wrapped' : 'bare'
    case 'ConditionalExpression': {
      const branches = [node.consequent, node.alternate].map((branch) =>
        classifyHandler(branch as Node, bindings, new Set(seen))
      )
      return branches.includes('bare')
        ? 'bare'
        : branches.includes('wrapped')
          ? 'wrapped'
          : 'opaque'
    }
    case 'MemberExpression': {
      const member = objectLiteralMember(node, bindings)
      if (member === undefined) return classifyHandler(node.object as Node, bindings, seen)
      if (member === 'unknown' || member.type === 'ObjectMethod') return 'bare'
      return classifyHandler(member.value as Node, bindings, seen)
    }
    case 'Identifier': {
      const name = node.name as string
      const binding = bindings.get(name)
      if (!binding || seen.has(name)) return 'opaque'
      seen.add(name)
      if (binding.type === 'FunctionDeclaration') return 'bare'
      return classifyHandler(binding.init as Node | undefined, bindings, seen)
    }
    default:
      return 'bare'
  }
}

/**
 * The property `handlers.GET` selects when `handlers` is a local object literal, so the selected
 * value is classified rather than the object. Later entries win, as they do at runtime; a spread
 * or computed key after the last match (or with no match) could supply the value, so the member is
 * `unknown` and cannot be shown to be wrapped. Undefined when the object is not a local literal.
 */
function objectLiteralMember(
  member: Node,
  bindings: Map<string, Node>
): Node | 'unknown' | undefined {
  const object = unwrap(member.object as Node)
  const property = member.property as Node
  if (object?.type !== 'Identifier' || member.computed || property.type !== 'Identifier') {
    return undefined
  }
  const binding = bindings.get(object.name as string)
  const literal = binding?.type === 'VariableDeclarator' ? unwrap(binding.init as Node) : undefined
  if (literal?.type !== 'ObjectExpression') return undefined
  let selected: Node | 'unknown' = 'unknown'
  for (const entry of literal.properties as Node[]) {
    const name = entry.type === 'SpreadElement' ? undefined : propertyKeyName(entry)
    if (name === undefined) selected = 'unknown'
    else if (name === property.name) selected = entry
  }
  return selected
}

/** Whether an arrow's expression body calls through a local binding that is a wrapped handler. */
function delegatesToWrapped(body: Node, bindings: Map<string, Node>, seen: Set<string>): boolean {
  let delegates = false
  walk(body, (node) => {
    if (delegates || node.type !== 'Identifier') return
    const name = node.name as string
    const binding = bindings.get(name)
    if (binding?.type !== 'VariableDeclarator' || seen.has(name)) return
    delegates =
      classifyHandler(binding.init as Node | undefined, bindings, new Set([...seen, name])) ===
      'wrapped'
  })
  return delegates
}

function findBareRouteHandlers(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const bindings = topLevelBindings(program)
  const report = (node: Node, verb: string) =>
    violations.push({ rule: 'bare-route-handler', file, line: lineOf(node), detail: verb })

  for (const statement of program.body as Node[]) {
    if (statement.type !== 'ExportNamedDeclaration' || statement.source) continue
    const declaration = statement.declaration as Node | null
    if (declaration?.type === 'FunctionDeclaration') {
      const verb = (declaration.id as Node | undefined)?.name as string | undefined
      if (verb && HTTP_VERBS.has(verb)) report(statement, verb)
      continue
    }
    if (declaration?.type === 'VariableDeclaration') {
      for (const declarator of declaration.declarations as Node[]) {
        const id = declarator.id as Node
        if (id.type !== 'Identifier' || !HTTP_VERBS.has(id.name as string)) continue
        if (classifyHandler(declarator.init as Node | undefined, bindings) === 'bare') {
          report(statement, id.name as string)
        }
      }
      continue
    }
    for (const specifier of (statement.specifiers as Node[] | undefined) ?? []) {
      const exported = specifier.exported as Node
      const verb =
        exported.type === 'Identifier' ? (exported.name as string) : stringValue(exported)
      if (!verb || !HTTP_VERBS.has(verb)) continue
      if (classifyHandler(specifier.local as Node, bindings) === 'bare') report(statement, verb)
    }
  }
  return violations
}

const CONTRACT_COPY_DIR = 'apps/sim/lib/mothership/generated/'
const CONTRACT_COPY_HEADER =
  '// GENERATED — do not edit. Source of truth: mothership worker packages/contracts/'

/**
 * A file `contracts:sync` copies from the Mothership worker, byte for byte except the imports it
 * rewrites to Sim's own contract sources.
 */
function isContractCopy(file: string, source: string): boolean {
  return file.startsWith(CONTRACT_COPY_DIR) && source.startsWith(CONTRACT_COPY_HEADER)
}

function isMemberExpression(node: Node): boolean {
  return node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression'
}

function isCallExpression(node: Node): boolean {
  return node.type === 'CallExpression' || node.type === 'OptionalCallExpression'
}

/** `logger` for `logger`, `this.logger` and `a?.logger`; undefined for anything else. */
function boundName(node: Node): string | undefined {
  if (node.type === 'Identifier') return node.name as string
  const property = node.property as Node | undefined
  return isMemberExpression(node) && !node.computed && property?.type === 'Identifier'
    ? (property.name as string)
    : undefined
}

/** A logger by name, or one derived from it with `withMetadata(…)`. */
function isLogger(node: Node | undefined): boolean {
  const current = unwrap(node)
  if (!current) return false
  if (isCallExpression(current)) {
    const callee = unwrap(current.callee as Node)
    return (
      callee !== undefined &&
      isMemberExpression(callee) &&
      boundName(callee) === 'withMetadata' &&
      isLogger(callee.object as Node)
    )
  }
  const name = boundName(current)
  return name !== undefined && LOGGER_NAME.test(name)
}

/**
 * The message a call logs: the first argument of `logger.info(…)`, `logger?.warn(…)` or
 * `logger[level](…)`, or the second of `logFn.call(logger, message)` and of a `log*` helper handed
 * the caller's logger, such as `logFailureOnce(logger, message, error)`.
 */
function loggedMessage(call: Node): Node | undefined {
  const callee = unwrap(call.callee as Node)
  const args = call.arguments as Node[]
  if (!callee) return undefined
  if (isMemberExpression(callee) && isLogger(callee.object as Node)) {
    const level = boundName(callee)
    return callee.computed || (level !== undefined && LOG_LEVELS.has(level)) ? args[0] : undefined
  }
  const handsLogger = isLogger(args[0])
  if (isMemberExpression(callee) && boundName(callee) === 'call')
    return handsLogger ? args[1] : undefined
  return callee.type === 'Identifier' && LOGGING_HELPER.test(callee.name as string) && handsLogger
    ? args[1]
    : undefined
}

/** `${requestId}`, `${ctx.requestId}`, `${requestId ?? 'unknown'}`: an interpolated request id. */
function isRequestIdReference(expression: Node): boolean {
  let current = unwrap(expression)
  while (
    current?.type === 'LogicalExpression' &&
    (current.operator === '??' || current.operator === '||')
  ) {
    current = unwrap(current.left as Node)
  }
  const name = current && boundName(current)
  return name !== undefined && REQUEST_ID_NAMES.has(name)
}

/** A message's parts in order: static text as strings, interpolations as nodes. */
function messageParts(message: Node): Array<string | Node> | undefined {
  if (message.type === 'TemplateLiteral') {
    const quasis = message.quasis as Node[]
    const expressions = message.expressions as Node[]
    return quasis.flatMap((quasi, index) => {
      const text = (quasi.value as { cooked: string | null }).cooked ?? ''
      return index < expressions.length ? [text, expressions[index]] : [text]
    })
  }
  if (message.type === 'BinaryExpression' && message.operator === '+') {
    const left = messageParts(message.left as Node) ?? [message.left as Node]
    const right = messageParts(message.right as Node) ?? [message.right as Node]
    return [...left, ...right]
  }
  const text = stringValue(message)
  return text === undefined ? undefined : [text]
}

/**
 * Local bindings by function, so a message or prefix built before the call is checked where it is
 * logged. A parameter is recorded without a value: it shadows an outer binding of the same name.
 */
type Bindings = Map<string, Node[]>

class MessageResolver {
  private readonly bindings = new Map<Node, Bindings>()
  /** `let` bindings by function; one reassigned anywhere in the file has no single value to follow. */
  private readonly lets = new Map<Node, Set<string>>()
  private readonly reassigned = new Set<string>()

  constructor(program: Node) {
    this.collect(program, program)
  }

  private declare(scope: Node, name: string, init?: Node): void {
    const names = this.bindings.get(scope) ?? new Map<string, Node[]>()
    names.set(name, [...(names.get(name) ?? []), ...(init ? [init] : [])])
    this.bindings.set(scope, names)
  }

  private collect(node: unknown, scope: Node): void {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) this.collect(child, scope)
      return
    }
    const current = node as Node
    let inner = scope
    if (FUNCTION_NODES.has(current.type)) {
      inner = current
      for (const param of (current.params as Node[]) ?? []) {
        if (param.type === 'Identifier') this.declare(inner, param.name as string)
      }
    }
    if (current.type === 'VariableDeclaration' && current.kind !== 'var') {
      for (const declarator of current.declarations as Node[]) {
        const id = declarator.id as Node
        if (id.type === 'Identifier') {
          this.declare(scope, id.name as string, (declarator.init as Node | null) ?? undefined)
          if (current.kind === 'let') {
            this.lets.set(scope, (this.lets.get(scope) ?? new Set()).add(id.name as string))
          }
        }
      }
    }
    const target = (current.type === 'AssignmentExpression' ? current.left : undefined) as
      Node | undefined
    if (target?.type === 'Identifier') this.reassigned.add(target.name as string)
    for (const [key, value] of Object.entries(current)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
      this.collect(value, inner)
    }
  }

  /** What `name` holds where it is used: the nearest enclosing function that declares it wins. */
  private resolve(name: string, scopes: Node[]): Node[] {
    for (let index = scopes.length - 1; index >= 0; index--) {
      const values = this.bindings.get(scopes[index])?.get(name)
      if (!values) continue
      return this.lets.get(scopes[index])?.has(name) && this.reassigned.has(name) ? [] : values
    }
    return []
  }

  /** The message's possible values: both arms of a ternary, and the local binding it names. */
  candidates(message: Node, scopes: Node[], seen = new Set<string>()): Node[] {
    const current = unwrap(message) ?? message
    if (current.type === 'ConditionalExpression') {
      return [
        ...this.candidates(current.consequent as Node, scopes, seen),
        ...this.candidates(current.alternate as Node, scopes, seen),
      ]
    }
    if (current.type === 'Identifier' && !seen.has(current.name as string)) {
      seen.add(current.name as string)
      return this.resolve(current.name as string, scopes).flatMap((init) =>
        this.candidates(init, scopes, seen)
      )
    }
    return [current]
  }

  /**
   * Whether a message opens with an interpolated tag or interpolates a request id. An interpolated
   * local binding counts as what it holds, so `${logPrefix}Saved` is checked as the
   * `[${requestId}] ` it was built from.
   */
  isTagged(message: Node, scopes: Node[], seen: Set<string>): boolean {
    const parts = messageParts(message)
    if (!parts) return false
    const firstInterpolation = parts.findIndex((part) => typeof part !== 'string')
    if (firstInterpolation === -1) return false
    const lead = parts
      .slice(0, firstInterpolation)
      .filter((part): part is string => typeof part === 'string')
      .join('')
    if (OPEN_TAG.test(lead)) return true
    return parts.some(
      (part) =>
        typeof part !== 'string' &&
        (isRequestIdReference(part) ||
          (part.type === 'Identifier' &&
            this.candidates(part, scopes, seen).some(
              (candidate) => candidate !== part && this.isTagged(candidate, scopes, seen)
            )))
    )
  }
}

function findLogMessageTags(file: string, source: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const resolver = new MessageResolver(program)
  const visit = (node: unknown, scopes: Node[]): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) visit(child, scopes)
      return
    }
    const current = node as Node
    const inner = FUNCTION_NODES.has(current.type) ? [...scopes, current] : scopes
    const message = isCallExpression(current) ? loggedMessage(current) : undefined
    if (message) {
      const seen = new Set<string>()
      const tagged = resolver
        .candidates(message, inner, seen)
        .find((candidate) => resolver.isTagged(candidate, inner, seen))
      if (tagged) {
        const text = source.slice(tagged.start as number, tagged.end as number).replace(/\s+/g, ' ')
        violations.push({
          rule: 'log-message-tag',
          file,
          line: lineOf(current),
          detail: text.length > 80 ? `${text.slice(0, 77)}...` : text,
        })
      }
    }
    for (const [key, value] of Object.entries(current)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
      visit(value, inner)
    }
  }
  visit(program, [program])
  return violations
}

/** Every `new LRUCache(…)` whose options object does not set `max` or `maxSize` as its own key. */
function findUnboundedLruCaches(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'NewExpression') return
    const callee = node.callee as Node
    if (boundName(callee) !== 'LRUCache') return
    const options = unwrap((node.arguments as Node[])[0])
    const bounded =
      options?.type === 'ObjectExpression' &&
      (options.properties as Node[]).some((property) => {
        if (property.type !== 'ObjectProperty' && property.type !== 'ObjectMethod') return false
        const key = propertyKeyName(property)
        return key === 'max' || key === 'maxSize'
      })
    if (!bounded) {
      violations.push({ rule: 'lru-cache-ceiling', file, line: lineOf(node), detail: 'LRUCache' })
    }
  })
  return violations
}

const V2_RESPONSE_HELPERS = 'apps/sim/app/api/v2/lib/response.ts'

/**
 * A `new Response(…)` body that is no body, a string, or `JSON.stringify(…)`: a hand-built JSON or
 * empty reply. Anything else (a stream, a buffer) is a binary body the v2 helpers don't cover.
 */
function isLiteralBody(body: Node | undefined): boolean {
  const node = body ? unwrap(body) : undefined
  if (!node || node.type === 'NullLiteral' || node.type === 'StringLiteral') return true
  if (node.type === 'TemplateLiteral') return true
  if (!isCallExpression(node)) return false
  const callee = node.callee as Node
  return (
    isMemberExpression(callee) &&
    unwrap(callee.object as Node)?.type === 'Identifier' &&
    (unwrap(callee.object as Node) as Node).name === 'JSON' &&
    boundName(callee) === 'stringify'
  )
}

function findV2RawResponses(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    const callee = node.callee as Node | undefined
    if (!callee) return
    let detail: string | undefined
    if (node.type === 'NewExpression' && callee.type === 'Identifier') {
      if (callee.name === 'NextResponse') detail = 'new NextResponse'
      else if (callee.name === 'Response' && isLiteralBody((node.arguments as Node[])[0]))
        detail = 'new Response'
    } else if (isCallExpression(node) && isMemberExpression(callee) && !callee.computed) {
      const object = unwrap(callee.object as Node)
      const objectName = object?.type === 'Identifier' ? (object.name as string) : undefined
      if (
        boundName(callee) === 'json' &&
        (objectName === 'NextResponse' || objectName === 'Response')
      ) {
        detail = `${objectName}.json`
      }
    }
    if (detail) violations.push({ rule: 'v2-raw-response', file, line: lineOf(node), detail })
  })
  return violations
}

/** `export { x } from '…'`, `export type { T } from '…'` and `export * from '…'`. */
function findNonBarrelReExports(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const statement of program.body as Node[]) {
    const isReExport =
      (statement.type === 'ExportNamedDeclaration' && statement.source) ||
      statement.type === 'ExportAllDeclaration'
    if (!isReExport) continue
    violations.push({
      rule: 'non-barrel-reexport',
      file,
      line: lineOf(statement),
      detail: stringValue(statement.source) ?? 'export from',
    })
  }
  return violations
}

/** Every `recordAudit(…)` call in a surface adapter, bare or through a namespace. */
function findRouteAudits(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    if (boundName(unwrap(node.callee as Node) as Node) !== 'recordAudit') return
    violations.push({ rule: 'route-audit', file, line: lineOf(node), detail: 'recordAudit' })
  })
  return violations
}

const PARALLEL_QUERY_HOOKS = new Set(['useQueries', 'useSuspenseQueries'])
/** The name of a workspace roster: `workspaces`, `orgWorkspaces`, `workspaceIds`, `workspaceList`. */
const WORKSPACE_LIST_NAME = /workspace(?:s|Ids|List)$/i

/** Every value an expression can take through a default or a condition: `a ?? b`, `on ? a : b`. */
function outcomes(node: Node | undefined): Node[] {
  const current = node ? unwrap(node) : undefined
  if (!current) return []
  if (
    current.type === 'LogicalExpression' &&
    (current.operator === '??' || current.operator === '||')
  )
    return [...outcomes(current.left as Node), ...outcomes(current.right as Node)]
  if (current.type === 'ConditionalExpression')
    return [...outcomes(current.consequent as Node), ...outcomes(current.alternate as Node)]
  return [current]
}

/** The lists a method chain can start from: `orgWorkspaces` for `orgWorkspaces.filter(…).map(…)`. */
function listNames(node: Node | undefined): string[] {
  return outcomes(node).flatMap((current) => {
    if (current.type === 'Identifier') return [current.name as string]
    if (isMemberExpression(current)) {
      const name = boundName(current)
      return name ? [name] : []
    }
    if (!isCallExpression(current)) return []
    const callee = unwrap(current.callee as Node)
    return callee && isMemberExpression(callee) ? listNames(callee.object as Node) : []
  })
}

/** `useQueries({ queries: workspaces.map(…) })`: one request per workspace on every mount. */
function findWorkspaceQueryFanouts(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const hook = boundName(unwrap(node.callee as Node) as Node)
    if (!hook || !PARALLEL_QUERY_HOOKS.has(hook)) return
    const options = unwrap((node.arguments as Node[])[0])
    if (options?.type !== 'ObjectExpression') return
    const queries = (options.properties as Node[]).find(
      (property) => property.type === 'ObjectProperty' && propertyKeyName(property) === 'queries'
    )
    const fanout = outcomes(queries?.value as Node | undefined).some((mapped) => {
      if (!isCallExpression(mapped)) return false
      const callee = unwrap(mapped.callee as Node)
      if (!callee || !isMemberExpression(callee)) return false
      const method = boundName(callee)
      if (method !== 'map' && method !== 'flatMap') return false
      return listNames(callee.object as Node).some((name) => WORKSPACE_LIST_NAME.test(name))
    })
    if (fanout) {
      violations.push({ rule: 'workspace-query-fanout', file, line: lineOf(node), detail: hook })
    }
  })
  return violations
}

const COMPONENT_NAME = /^[A-Z][A-Za-z0-9]*$/
const HOOK_NAME = /^use[A-Z0-9]/
/** Each wrapper's position of the props among its type arguments: `memo<P>`, `forwardRef<R, P>`. */
const COMPONENT_WRAPPERS = new Map([
  ['memo', 0],
  ['forwardRef', 1],
])
const COMPONENT_TYPES = new Set(['FC', 'FunctionComponent'])

/** `const Row: FC<{ id: string }> = …`: the props are the component type's first argument. */
function hasInlineComponentType(id: Node): boolean {
  const type = (id.typeAnnotation as Node | undefined)?.typeAnnotation as Node | undefined
  if (type?.type !== 'TSTypeReference') return false
  const typeName = type.typeName as Node
  const name = typeName.type === 'TSQualifiedName' ? (typeName.right as Node).name : typeName.name
  const first = ((type.typeParameters as Node | undefined)?.params as Node[] | undefined)?.[0]
  return COMPONENT_TYPES.has(name as string) && first?.type === 'TSTypeLiteral'
}

/**
 * The component inside any nesting of `memo(…)` and `forwardRef(…)`, and whether a wrapper was
 * given its props inline as a type argument (`forwardRef<HTMLDivElement, { id: string }>(…)`).
 */
function wrappedComponent(init: Node | undefined): { fn: Node | undefined; inlineType: boolean } {
  let current = init
  let inlineType = false
  while (current && isCallExpression(current)) {
    const callee = unwrap(current.callee as Node)
    const name = callee && boundName(callee)
    const propsIndex = name === undefined ? undefined : COMPONENT_WRAPPERS.get(name)
    if (propsIndex === undefined) break
    const typeArguments = (current.typeParameters as Node | undefined)?.params as Node[] | undefined
    if (typeArguments?.[propsIndex]?.type === 'TSTypeLiteral') inlineType = true
    current = unwrap((current.arguments as Node[])[0])
  }
  return { fn: current, inlineType }
}

/** A component or hook whose first parameter is typed with an inline object type literal. */
function findInlineProps(file: string, program: Node): Violation[] {
  const component = file.endsWith('.tsx')
  const violations: Violation[] = []
  const seen = new Set<Node>()
  const check = (name: string | undefined, fn: Node | undefined) => {
    if (!name || !fn || seen.has(fn)) return
    if (!(HOOK_NAME.test(name) || (component && COMPONENT_NAME.test(name)))) return
    if (
      !['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(fn.type)
    ) {
      return
    }
    const param = (fn.params as Node[])[0]
    const first = param?.type === 'AssignmentPattern' ? (param.left as Node) : param
    const annotation = (first?.typeAnnotation as Node | undefined)?.typeAnnotation as
      Node | undefined
    seen.add(fn)
    if (annotation?.type === 'TSTypeLiteral') {
      violations.push({ rule: 'inline-props', file, line: lineOf(first), detail: name })
    }
  }
  /** A declared component's props can be inline in its type or a wrapper's type argument too. */
  const checkDeclared = (
    name: string,
    at: Node,
    wrapped: { fn: Node | undefined; inlineType: boolean },
    inlineComponentType: boolean
  ) => {
    if (!(component && (wrapped.inlineType || inlineComponentType))) {
      check(name, wrapped.fn)
      return
    }
    violations.push({ rule: 'inline-props', file, line: lineOf(at), detail: name })
    if (wrapped.fn) seen.add(wrapped.fn)
  }
  walk(program, (node) => {
    if (node.type === 'ExportDefaultDeclaration' && component) {
      // An anonymous default export is still the file's component.
      const declaration = node.declaration as Node
      const name = ((declaration.id as Node | null | undefined)?.name as string) ?? 'Default'
      checkDeclared(name, declaration, wrappedComponent(unwrap(declaration)), false)
    } else if (node.type === 'VariableDeclarator' && (node.id as Node).type === 'Identifier') {
      const id = node.id as Node
      checkDeclared(
        id.name as string,
        id,
        wrappedComponent(unwrap(node.init as Node)),
        component && hasInlineComponentType(id)
      )
    } else if (
      (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') &&
      node.id
    ) {
      check((node.id as Node).name as string, node)
    }
  })
  return violations
}

/** The one module that may build an error toast from `getUserFacingErrorMessage` by hand. */
const ERROR_TOAST_HELPER = 'apps/sim/lib/api/client/error-toast.ts'
/** emcn's own source, held to the same chrome rules as the app's UI modules. */
const EMCN_MODULE = /^packages\/emcn\/src\//
/** The browser extension and the desktop app's own windows: Tailwind on the app's tokens. */
const STYLE_MODULE = /^apps\/(?:extension\/src|desktop\/src\/renderer)\//
/** A raw colour inside an arbitrary value: `bg-[#fff]`, `shadow-[0_1px_rgba(0,0,0,.1)]`, `[color:#fff]`. */
const ARBITRARY_COLOUR =
  /^(?:[a-z-]+-)?\[[^\]]*(?:#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z_-])|\b(?:rgba?|hsla?|oklch|oklab)\()/
/** A colour utility on Tailwind's stock palette: `text-gray-500`, `ring-blue-500/50`. */
const PALETTE_COLOUR =
  /^(?:bg|text|border(?:-[trblxyse])?|fill|stroke|ring|ring-offset|outline|divide|decoration|placeholder|caret|accent|from|via|to|shadow)-(?:gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}(?:\/\S+)?$/
/**
 * Values whose `h-*` and `w-*` are the same length, so `size-*` says it once. `screen` and the
 * viewport units differ per axis (`h-screen` is 100vh, `w-screen` 100vw) and are left alone.
 */
const SIZE_VALUE = /^(?:\d+(?:\.\d+)?|\d+\/\d+|full|auto|px|fit|min|max|\[[^\]]+\])$/
const RAW_Z_INDEX = /^-?z-(?:\d+|\[\d+\])$/
/** DOM elements whose `title` attribute is their accessible name or their content, not a tooltip. */
const TITLED_ELEMENTS = new Set(['iframe', 'abbr', 'link', 'style', 'meta'])
/** Components that pass `title` straight to their DOM element, where it is a native tooltip. */
const TITLE_FORWARDING_COMPONENTS = new Set(['Chip', 'ChipLink', 'Button', 'Link'])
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

/** The utility a class token applies once its variants (`md:`, `[&_svg]:`) and `!` are dropped. */
function utilityOf(token: string): string {
  let depth = 0
  let start = 0
  for (let index = 0; index < token.length; index++) {
    const char = token[index]
    if (char === '[' || char === '(') depth++
    else if (char === ']' || char === ')') depth--
    else if (char === ':' && depth === 0) start = index + 1
  }
  return token.slice(start).replace(/^!|!$/g, '')
}

/** The variant prefix of a class token, kept so `md:h-4` and `w-4` are not one size. */
function variantsOf(token: string): string {
  return token.slice(0, token.length - utilityOf(token).length).replace(/!$/, '')
}

/** Each whitespace-separated class token of a string chunk, with the line it sits on. */
function classTokens(text: string, line: number): Array<{ token: string; line: number }> {
  const tokens: Array<{ token: string; line: number }> = []
  text.split('\n').forEach((row, offset) => {
    for (const token of row.split(/\s+/)) if (token) tokens.push({ token, line: line + offset })
  })
  return tokens
}

function findRawColours(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const { token, line: tokenLine } of classTokens(text, line)) {
      const utility = utilityOf(token)
      if (ARBITRARY_COLOUR.test(utility) || PALETTE_COLOUR.test(utility)) {
        violations.push({ rule: 'raw-colour', file, line: tokenLine, detail: token })
      }
    }
  }
  return violations
}

function findSizePairs(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    const heights = new Map<string, { token: string; line: number }>()
    const widths = new Map<string, string>()
    for (const entry of classTokens(text, line)) {
      const match = /^([hw])-(.+)$/.exec(utilityOf(entry.token))
      if (!match || !SIZE_VALUE.test(match[2])) continue
      const key = `${variantsOf(entry.token)}|${match[2]}|${entry.token.endsWith('!')}`
      if (match[1] === 'h') heights.set(key, entry)
      else widths.set(key, entry.token)
    }
    for (const [key, height] of heights) {
      const width = widths.get(key)
      if (width === undefined) continue
      violations.push({
        rule: 'size-shorthand',
        file,
        line: height.line,
        detail: `${height.token} ${width} → ${variantsOf(height.token)}size-${key.split('|')[1]}`,
      })
    }
  }
  return violations
}

/**
 * A raw `z-N` in a class list that also says `fixed`: one string, or every string of one
 * `className` attribute, so `cn('fixed inset-0', 'z-50')` counts as one list.
 */
function findOverlayZIndexes(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const seen = new Set<string>()
  const check = (chunks: Array<{ text: string; line: number }>) => {
    const tokens = chunks.flatMap(({ text, line }) => classTokens(text, line))
    if (!tokens.some(({ token }) => utilityOf(token) === 'fixed')) return
    for (const { token, line } of tokens) {
      const key = `${line}:${token}`
      if (!RAW_Z_INDEX.test(utilityOf(token)) || seen.has(key)) continue
      seen.add(key)
      violations.push({ rule: 'overlay-z-index', file, line, detail: token })
    }
  }
  walk(program, (node) => {
    if (node.type === 'JSXAttribute' && jsxAttributeName(node) === 'className') {
      check(stringChunks(node))
    }
  })
  for (const chunk of stringChunks(program)) check([chunk])
  return violations.sort((a, b) => a.line - b.line)
}

function jsxAttributeName(attribute: Node): string | undefined {
  if (attribute.type !== 'JSXAttribute') return undefined
  const name = attribute.name as Node
  return name.type === 'JSXIdentifier' ? (name.name as string) : undefined
}

/** The literal text of a JSX attribute: `a='x'`, `a={'x'}`, or a template with no interpolation. */
function jsxAttributeText(attribute: Node): string | undefined {
  const value = attribute.value as Node | null
  if (!value) return undefined
  if (value.type === 'StringLiteral') return value.value as string
  if (value.type === 'JSXExpressionContainer') return stringValue(value.expression)
  return undefined
}

/** Every literal a JSX attribute can take: its text, or each literal branch of a conditional. */
function jsxAttributeTexts(attribute: Node): string[] {
  const text = jsxAttributeText(attribute)
  if (text !== undefined) return [text]
  const value = attribute.value as Node | null
  return value?.type === 'JSXExpressionContainer' ? titleStarts(value.expression as Node) : []
}

function findNativeTitles(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXOpeningElement') return
    const name = node.name as Node
    if (name.type !== 'JSXIdentifier') return
    const element = name.name as string
    if (!/^[a-z]/.test(element) && !TITLE_FORWARDING_COMPONENTS.has(element)) return
    if (TITLED_ELEMENTS.has(element)) return
    for (const attribute of node.attributes as Node[]) {
      if (jsxAttributeName(attribute) !== 'title') continue
      violations.push({
        rule: 'native-title',
        file,
        line: lineOf(attribute),
        detail: `<${name.name}>`,
      })
    }
  })
  return violations
}

function findUnlabelledIconControls(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXOpeningElement') return
    const name = node.name as Node
    if (name.type !== 'JSXIdentifier') return
    const attributes = node.attributes as Node[]
    if (attributes.some((attribute) => attribute.type === 'JSXSpreadAttribute')) return
    const byName = new Map(attributes.map((attribute) => [jsxAttributeName(attribute), attribute]))
    if (byName.has('aria-label') || byName.has('aria-labelledby')) return
    const size = byName.get('size')
    const iconSized =
      name.name === 'Button' &&
      size !== undefined &&
      jsxAttributeTexts(size).some((text) => /^icon(?:-sm)?$/.test(text))
    const iconOnly = byName.get('iconOnly')
    const iconOnlyChip =
      (name.name === 'Chip' || name.name === 'ChipLink') &&
      iconOnly !== undefined &&
      !(
        (iconOnly.value as Node | null)?.type === 'JSXExpressionContainer' &&
        ((iconOnly.value as Node).expression as Node).type === 'BooleanLiteral' &&
        (((iconOnly.value as Node).expression as Node).value as boolean) === false
      )
    if (iconSized || iconOnlyChip) {
      violations.push({
        rule: 'icon-only-label',
        file,
        line: lineOf(node),
        detail: `<${name.name}>`,
      })
    }
  })
  return violations
}

/** `toast.error(…)` or `toastError(…)`. */
function isErrorToastCall(node: Node): boolean {
  if (node.type !== 'CallExpression') return false
  const callee = node.callee as Node
  if (callee.type === 'Identifier') return callee.name === 'toastError'
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    (callee.object as Node).type === 'Identifier' &&
    (callee.object as Node).name === 'toast' &&
    (callee.property as Node).name === 'error'
  )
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
    if (!isErrorToastCall(node) || (node.callee as Node).type === 'Identifier') return
    const options = unwrap((node.arguments as Node[])[1])
    if (options?.type !== 'ObjectExpression') return
    for (const property of options.properties as Node[]) {
      if (property.type !== 'ObjectProperty' || propertyKeyName(property) !== 'description')
        continue
      if (isToastErrorDescription(property.value as Node)) {
        violations.push({
          rule: 'toast-error-helper',
          file,
          line: lineOf(node),
          detail: 'toast.error',
        })
      }
    }
  })
  return violations
}

/** The fixed text an error toast's title starts with, per branch: `'Couldn't x'`, `` `Couldn't ${y}` ``. */
function titleStarts(node: Node | undefined): string[] {
  const current = unwrap(node)
  if (!current) return []
  if (current.type === 'ConditionalExpression') {
    return [...titleStarts(current.consequent as Node), ...titleStarts(current.alternate as Node)]
  }
  if (current.type === 'StringLiteral') return [current.value as string]
  if (current.type === 'TemplateLiteral') {
    const head = ((current.quasis as Node[])[0].value as { cooked: string }).cooked
    return head ? [head] : []
  }
  return []
}

const OMNIBOX_PLACEHOLDER = 'Search or enter a URL'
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
const TOAST_METHODS = new Set(['success', 'error', 'info', 'warning', 'message', 'loading'])

/** `toast(…)`, `toast.success(…)` and the other `toast.<kind>(…)`, or `toastError(…)`. */
function isToastCall(node: Node): boolean {
  if (node.type !== 'CallExpression') return false
  const callee = node.callee as Node
  if (callee.type === 'Identifier') return callee.name === 'toast' || callee.name === 'toastError'
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    (callee.object as Node).type === 'Identifier' &&
    (callee.object as Node).name === 'toast' &&
    TOAST_METHODS.has((callee.property as Node).name as string)
  )
}

/** The fixed text a toast's title ends with, per branch: `'Saved.'`, `` `${n} rows copied.` ``. */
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
    return tail ? [tail] : []
  }
  return []
}

/** A JSX element's tag as written: `label`, `Checkbox`, `Tooltip.Trigger`. */
function jsxElementName(element: Node): string | undefined {
  const name = (element.openingElement as Node | undefined)?.name as Node | undefined
  if (!name) return undefined
  if (name.type === 'JSXIdentifier') return name.name as string
  if (name.type === 'JSXMemberExpression') {
    const object = name.object as Node
    const property = name.property as Node
    if (object.type === 'JSXIdentifier') return `${object.name}.${property.name}`
  }
  return undefined
}

/** Whether a JSX subtree renders an element whose tag `matches`, the root itself excluded. */
function containsElement(root: Node, matches: (name: string) => boolean): boolean {
  let found = false
  walk(root.children, (node) => {
    if (found || node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (name && matches(name)) found = true
  })
  return found
}

function findUiCopy(file: string, program: Node, uiModule: boolean): Violation[] {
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
    if (/^(?:Create|Add) new\b/.test(text)) flag(node, `'${text}' → New {noun}`)
  }
  walk(program, (node) => {
    if (isToastCall(node)) {
      const title = (node.arguments as Node[])[0]
      for (const end of titleEnds(title)) {
        if (end.endsWith('.')) flag(node, `toast '${end}' → no trailing period`)
      }
      if (productCopy) {
        for (const text of new Set([...titleStarts(title), ...titleEnds(title)])) {
          checkWording(node, text)
        }
      }
    }
    if (isErrorToastCall(node)) {
      for (const start of titleStarts((node.arguments as Node[])[0])) {
        if (!start.startsWith("Couldn't ")) flag(node, `error toast '${start}' → Couldn't …`)
      }
      return
    }
    if (!uiModule) return
    if (node.type === 'JSXElement' && jsxElementName(node) === 'ChipConfirmModal') {
      const text = ((node.openingElement as Node).attributes as Node[]).find(
        (attribute) => jsxAttributeName(attribute) === 'text'
      )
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
    if (node.type === 'JSXAttribute') {
      const prop = jsxAttributeName(node)
      const text = jsxAttributeText(node)
      if (prop && text !== undefined && COPY_PROPS.has(prop)) checkCopy(node, prop, text)
    } else if (node.type === 'ObjectProperty') {
      const prop = propertyKeyName(node)
      const text = stringValue(node.value)
      if (prop && text !== undefined && COPY_PROPS.has(prop)) checkCopy(node, prop, text)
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
  })
  return violations
}

function findDirectClipboardWrites(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isMemberExpression(node) || node.computed) return
    const method = (node.property as Node).name
    if (method !== 'writeText' && method !== 'write') return
    const object = unwrap(node.object as Node)
    if (
      object &&
      isMemberExpression(object) &&
      !object.computed &&
      (object.object as Node).type === 'Identifier' &&
      (object.object as Node).name === 'navigator' &&
      (object.property as Node).name === 'clipboard'
    ) {
      violations.push({
        rule: 'clipboard-direct',
        file,
        line: lineOf(node),
        detail: `clipboard.${method}`,
      })
    }
  })
  return violations
}

const HOVER_VARIANT = /(?:^|:)(?:hover|hover-hover|group-hover(?:\/[\w-]+)?):/
const HOVER_MOTION = /^-?(?:scale(?:-[xy])?|blur)-/
const ARBITRARY_RADIUS_SHADOW =
  /^(?:rounded(?:-(?:[trblse]|tl|tr|br|bl|ss|se|es|ee))?|shadow)-\[(.+)\]$/
const MENU_WIDTH = /^(?:min-)?w-\[/
const TOOLTIP_TRIGGERS = new Set(['Tooltip.Trigger', 'TooltipTrigger'])
const INFO_ICONS = new Set(['CircleInfo', 'InfoIcon'])
const LOCALE_METHODS = new Set(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'])

/** Class-string tokens of a UI module: `hover-reveal`, `hover-scale`, `arbitrary-radius-shadow`. */
function findClassTokenRules(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const { token, line: tokenLine } of classTokens(text, line)) {
      if (token.includes('hover-hover:group-hover')) {
        violations.push({ rule: 'hover-reveal', file, line: tokenLine, detail: token })
      }
      const utility = utilityOf(token)
      if (HOVER_VARIANT.test(variantsOf(token)) && HOVER_MOTION.test(utility)) {
        violations.push({ rule: 'hover-scale', file, line: tokenLine, detail: token })
      }
      const value = ARBITRARY_RADIUS_SHADOW.exec(utility)?.[1]
      if (value && value !== 'inherit' && !/^var\(--[\w-]+\)$/.test(value)) {
        violations.push({ rule: 'arbitrary-radius-shadow', file, line: tokenLine, detail: token })
      }
    }
  }
  return violations
}

/** `checkbox-row`, `menu-width` and `info-hint`: hand-built versions of an emcn part. */
function findHandBuiltParts(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (name === 'label' && containsElement(node, (child) => child === 'Checkbox')) {
      violations.push({ rule: 'checkbox-row', file, line: lineOf(node), detail: '<label>' })
    } else if (name && TOOLTIP_TRIGGERS.has(name)) {
      if (containsElement(node, (child) => INFO_ICONS.has(child))) {
        violations.push({ rule: 'info-hint', file, line: lineOf(node), detail: `<${name}>` })
      }
    } else if (name === 'DropdownMenuContent') {
      const className = ((node.openingElement as Node).attributes as Node[]).find(
        (attribute) => jsxAttributeName(attribute) === 'className'
      )
      if (!className) return
      for (const { text, line } of stringChunks(className)) {
        for (const { token, line: tokenLine } of classTokens(text, line)) {
          if (MENU_WIDTH.test(utilityOf(token))) {
            violations.push({ rule: 'menu-width', file, line: tokenLine, detail: token })
          }
        }
      }
    }
  })
  return violations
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
        callee?.type === 'MemberExpression' &&
        !callee.computed &&
        (callee.object as Node).type === 'Identifier' &&
        (callee.object as Node).name === 'Intl' &&
        (callee.property as Node).name === 'DateTimeFormat'
      ) {
        violations.push({
          rule: 'locale-format',
          file,
          line: lineOf(node),
          detail: 'Intl.DateTimeFormat',
        })
      }
    }
  })
  return violations
}

/** Each local name an `import` binds, with its module and the name it was exported under. */
function importBindings(program: Node): Map<string, { source: string; imported: string }> {
  const bindings = new Map<string, { source: string; imported: string }>()
  for (const statement of program.body as Node[]) {
    if (statement.type !== 'ImportDeclaration') continue
    const source = stringValue(statement.source) ?? ''
    for (const specifier of statement.specifiers as Node[]) {
      const imported =
        specifier.type === 'ImportSpecifier'
          ? (((specifier.imported as Node).name as string | undefined) ??
            stringValue(specifier.imported))
          : undefined
      bindings.set((specifier.local as Node).name as string, {
        source,
        imported: imported ?? '*',
      })
    }
  }
  return bindings
}

/**
 * Every name the file binds anywhere (imports, declarations, parameters, catch clauses). It
 * over-counts (an object pattern's keys too), which only ever spares a call from a finding.
 */
function boundNames(program: Node): Set<string> {
  const names = new Set<string>()
  const collect = (pattern: unknown) =>
    walk(pattern, (node) => {
      if (node.type === 'Identifier') names.add(node.name as string)
    })
  walk(program, (node) => {
    if (node.type === 'VariableDeclarator') collect(node.id)
    else if (node.type === 'CatchClause') collect(node.param)
    else if (FUNCTION_NODES.has(node.type)) {
      collect(node.params)
      if (node.id) collect(node.id)
    } else if (
      node.type === 'ImportSpecifier' ||
      node.type === 'ImportDefaultSpecifier' ||
      node.type === 'ImportNamespaceSpecifier'
    ) {
      collect(node.local)
    } else if (node.type === 'ClassDeclaration' && node.id) collect(node.id)
  })
  return names
}

const NATIVE_DIALOGS = new Set(['alert', 'confirm', 'prompt'])
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self'])

/** `window.confirm(…)`, `alert(…)` and the other browser dialogs, unless the file binds the name. */
function findNativeDialogs(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  let bound: Set<string> | undefined
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const callee = unwrap(node.callee as Node)
    if (!callee) return
    let name: string | undefined
    if (callee.type === 'Identifier' && NATIVE_DIALOGS.has(callee.name as string)) {
      bound ??= boundNames(program)
      if (!bound.has(callee.name as string)) name = callee.name as string
    } else if (isMemberExpression(callee) && !callee.computed) {
      const object = unwrap(callee.object as Node)
      const method = (callee.property as Node).name as string
      if (
        object?.type === 'Identifier' &&
        GLOBAL_OBJECTS.has(object.name as string) &&
        NATIVE_DIALOGS.has(method)
      ) {
        name = `${object.name}.${method}`
      }
    }
    if (name) violations.push({ rule: 'native-dialog', file, line: lineOf(node), detail: name })
  })
  return violations
}

/** The literal class text of a JSX element's `className`, every string of it joined. */
function classNameText(element: Node): string {
  const attribute = ((element.openingElement as Node).attributes as Node[]).find(
    (candidate) => jsxAttributeName(candidate) === 'className'
  )
  return attribute
    ? stringChunks(attribute)
        .map(({ text }) => text)
        .join(' ')
    : ''
}

/** The trimmed text of an element's own `JSXText` children, joined. */
function ownText(element: Node): string {
  return (element.children as Node[])
    .filter((child) => child.type === 'JSXText')
    .map((child) => (child.value as string).trim())
    .filter(Boolean)
    .join(' ')
}

/** A skeleton (`animate-pulse`, a `…Skeleton` element) or a bare `Loading…` line in a DOM element. */
function findLoadingStates(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const { token, line: tokenLine } of classTokens(text, line)) {
      if (utilityOf(token) === 'animate-pulse') {
        violations.push({ rule: 'loading-state', file, line: tokenLine, detail: token })
      }
    }
  }
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (!name) return
    if (/Skeleton$/.test(name)) {
      violations.push({ rule: 'loading-state', file, line: lineOf(node), detail: `<${name}>` })
    } else if (
      /^[a-z]/.test(name) &&
      /^Loading\b/.test(ownText(node)) &&
      !/(?:^|\s)sr-only(?:\s|$)/.test(classNameText(node))
    ) {
      violations.push({
        rule: 'loading-state',
        file,
        line: lineOf(node),
        detail: `<${name}>${ownText(node)}`,
      })
    }
  })
  return violations.sort((a, b) => a.line - b.line)
}

/** Dialog parts whose own error line is `ChipModalError`. */
const MODAL_ELEMENTS = new Set(['ChipModal', 'ChipModalBody', 'ChipConfirmModal'])

/** A hand-built `role='alert'` error line in error ink inside a dialog. */
function findModalErrors(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const seen = new Set<Node>()
  walk(program, (modal) => {
    if (modal.type !== 'JSXElement' || !MODAL_ELEMENTS.has(jsxElementName(modal) ?? '')) return
    walk(modal.children, (node) => {
      if (node.type !== 'JSXElement' || seen.has(node)) return
      const name = jsxElementName(node)
      if (!name || !/^[a-z]/.test(name)) return
      const attributes = (node.openingElement as Node).attributes as Node[]
      const role = attributes.find((attribute) => jsxAttributeName(attribute) === 'role')
      if (!role || jsxAttributeText(role) !== 'alert') return
      if (!classNameText(node).includes('text-[var(--text-error)]')) return
      seen.add(node)
      violations.push({ rule: 'modal-error', file, line: lineOf(node), detail: `<${name}>` })
    })
  })
  return violations.sort((a, b) => a.line - b.line)
}

const CHIP_COMPONENTS = new Set(['Chip', 'ChipLink'])
const CHIP_WEIGHT = /^font-(?:medium|semibold|bold)$/
/** An outer margin; `auto` margins align a chip in its row and are layout, not spacing. */
const CHIP_MARGIN = /^-?m[trblxyse]?-(?!auto$)/

/** A `Chip`/`ChipLink` whose `className` sets a font weight or an outer margin. */
function findChipChrome(file: string, program: Node): Violation[] {
  const imports = importBindings(program)
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXElement') return
    const name = jsxElementName(node)
    if (!name || !CHIP_COMPONENTS.has(imports.get(name)?.imported ?? '')) return
    const attribute = ((node.openingElement as Node).attributes as Node[]).find(
      (candidate) => jsxAttributeName(candidate) === 'className'
    )
    if (!attribute) return
    for (const { text, line } of stringChunks(attribute)) {
      for (const { token, line: tokenLine } of classTokens(text, line)) {
        const utility = utilityOf(token)
        if (CHIP_WEIGHT.test(utility) || CHIP_MARGIN.test(utility)) {
          violations.push({
            rule: 'chip-chrome',
            file,
            line: tokenLine,
            detail: `<${name}> ${token}`,
          })
        }
      }
    }
  })
  return violations
}

/** Native input types emcn draws itself: `Checkbox`, `ChipDatePicker`, `ChipTimePicker`, `Slider`, … */
const NATIVE_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
  'range',
  'color',
])

/** A native `<select>`, or an `<input>` whose literal `type` emcn has a control for. */
function findNativeControls(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXOpeningElement') return
    const name = node.name as Node
    if (name.type !== 'JSXIdentifier') return
    if (name.name === 'select') {
      violations.push({ rule: 'native-control', file, line: lineOf(node), detail: '<select>' })
      return
    }
    if (name.name !== 'input') return
    const type = (node.attributes as Node[]).find(
      (attribute) => jsxAttributeName(attribute) === 'type'
    )
    const value = type ? jsxAttributeText(type) : undefined
    if (value && NATIVE_INPUT_TYPES.has(value)) {
      violations.push({
        rule: 'native-control',
        file,
        line: lineOf(node),
        detail: `<input type='${value}'>`,
      })
    }
  })
  return violations
}

const HOVER_HANDLERS = new Set(['onMouseEnter', 'onMouseOver', 'onPointerEnter', 'onPointerOver'])
const OPEN_SETTER = /^(?:set[A-Z]\w*Open|setOpen|onOpenChange)$/

/** A hover handler written inline that opens something: `onMouseEnter={() => setMenuOpen(true)}`. */
function findHoverOpens(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXAttribute' || !HOVER_HANDLERS.has(jsxAttributeName(node) ?? '')) return
    let opens = false
    walk(node.value, (part) => {
      if (opens || !isCallExpression(part)) return
      const callee = unwrap(part.callee as Node)
      const name = callee ? boundName(callee) : undefined
      const first = unwrap((part.arguments as Node[])[0])
      opens =
        name !== undefined &&
        OPEN_SETTER.test(name) &&
        first?.type === 'BooleanLiteral' &&
        first.value === true
    })
    if (opens) {
      violations.push({
        rule: 'hover-open',
        file,
        line: lineOf(node),
        detail: jsxAttributeName(node) ?? '',
      })
    }
  })
  return violations
}

/**
 * The one mark per verb (`sim-ui-copy.md` "Action verbs", the `row-actions` builders), keyed by
 * the label it opens. Checked first to last; the first pattern that matches a label decides.
 */
const VERB_ICONS: Array<{ label: RegExp; icons: readonly string[] }> = [
  { label: /^Delete\b/, icons: ['Trash'] },
  { label: /^(?:Rename|Edit)\b/, icons: ['Pencil'] },
  { label: /^Copy\b.*\blink$/, icons: ['Link'] },
  { label: /^(?:Copy|Duplicate)\b/, icons: ['Duplicate'] },
  { label: /^Share$/, icons: ['Share'] },
  { label: /^Open in new tab$/, icons: ['ArrowUpRight'] },
  { label: /^(?:Download|Export)\b/, icons: ['Download'] },
  { label: /^Pin$/, icons: ['Pin'] },
  { label: /^Unpin$/, icons: ['PinOff'] },
  { label: /^Move to\b/, icons: ['FolderInput'] },
  { label: /^New folder$/, icons: ['FolderPlus'] },
  { label: /^Retry\b/, icons: ['RefreshCw'] },
  { label: /^Invite\b/, icons: ['UserPlus'] },
  { label: /^Disconnect\b/, icons: ['Unlink'] },
  { label: /^Upload\b/, icons: ['Upload', 'ImageUp'] },
]

/** The mark a verb's label must carry, or undefined when the label names no mapped verb. */
function expectedIcons(label: string): readonly string[] | undefined {
  return VERB_ICONS.find((entry) => entry.label.test(label))?.icons
}

/**
 * A command whose visible label and icon are both written out where the label's verb has one
 * mark: a menu action object (`label` and `icon` beside `onSelect`, `href` or `children`), or an
 * element whose own text is the label and whose `icon`/`leftIcon` prop or single emcn icon child
 * is the mark. An icon-only control (a toolbar button whose `label` is its tooltip) is not read:
 * there the mark tells apart commands that share a verb (`Delete row`, `Delete column`). The icon
 * is compared by the name it was imported under, so an alias does not hide it.
 */
function findActionIcons(file: string, program: Node): Violation[] {
  const imports = importBindings(program)
  const violations: Violation[] = []
  const check = (node: Node, label: string | undefined, local: string | undefined) => {
    if (!label || !local) return
    const icons = expectedIcons(label)
    const icon = imports.get(local)?.imported ?? local
    if (icons && !icons.includes(icon)) {
      violations.push({
        rule: 'action-icon',
        file,
        line: lineOf(node),
        detail: `'${label}' with ${icon} → ${icons.join(' or ')}`,
      })
    }
  }
  walk(program, (node) => {
    if (node.type === 'ObjectExpression') {
      let label: string | undefined
      let icon: string | undefined
      let command = false
      for (const property of node.properties as Node[]) {
        const key =
          property.type === 'ObjectProperty' || property.type === 'ObjectMethod'
            ? propertyKeyName(property)
            : undefined
        if (key === 'onSelect' || key === 'href' || key === 'children') command = true
        if (property.type !== 'ObjectProperty') continue
        const value = unwrap(property.value as Node)
        if (key === 'label') label = stringValue(value)
        if (key === 'icon' && value?.type === 'Identifier') icon = value.name as string
      }
      if (command) check(node, label, icon)
      return
    }
    if (node.type !== 'JSXElement') return
    const attributes = (node.openingElement as Node).attributes as Node[]
    const label = ownText(node) || undefined
    if (!label) return
    const iconAttribute = attributes.find((attribute) =>
      ['icon', 'leftIcon', 'leadingIcon'].includes(jsxAttributeName(attribute) ?? '')
    )
    const iconContainer = iconAttribute?.value as Node | null | undefined
    const iconValue =
      iconContainer?.type === 'JSXExpressionContainer'
        ? unwrap(iconContainer.expression as Node)
        : undefined
    if (iconValue?.type === 'Identifier') {
      check(node, label, iconValue.name as string)
      return
    }
    const childIcons = (node.children as Node[]).filter((child) => {
      if (child.type !== 'JSXElement' || (child.children as Node[]).length > 0) return false
      const name = jsxElementName(child)
      return name !== undefined && imports.get(name)?.source === '@sim/emcn/icons'
    })
    if (childIcons.length === 1) check(node, label, jsxElementName(childIcons[0]))
  })
  return violations
}

/** Delete and Remove commands: the menu row paints them with `destructive`, never by hand. */
const DESTRUCTIVE_LABEL = /^(?:Delete|Remove)\b/

/**
 * A `DropdownMenuItem` reading `Delete…`/`Remove…` without `variant='destructive'`, or a menu
 * action object (`label` beside `onSelect`) reading so without `destructive` or `variant`.
 */
function findDestructiveItems(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type === 'JSXElement' && jsxElementName(node) === 'DropdownMenuItem') {
      const text = ownText(node)
      if (!DESTRUCTIVE_LABEL.test(text)) return
      const variant = ((node.openingElement as Node).attributes as Node[]).find(
        (attribute) => jsxAttributeName(attribute) === 'variant'
      )
      if (variant && !jsxAttributeTexts(variant).every((value) => value !== 'destructive')) return
      violations.push({ rule: 'destructive-item', file, line: lineOf(node), detail: text })
    } else if (node.type === 'ObjectExpression') {
      const keys = new Map<string, Node>()
      for (const property of node.properties as Node[]) {
        if (property.type === 'SpreadElement') return
        const key =
          property.type === 'ObjectProperty' || property.type === 'ObjectMethod'
            ? propertyKeyName(property)
            : undefined
        if (key) keys.set(key, property)
      }
      const label = stringValue(unwrap(keys.get('label')?.value as Node | undefined))
      if (!label || !DESTRUCTIVE_LABEL.test(label) || !keys.has('onSelect')) return
      if (keys.has('destructive') || keys.has('variant')) return
      violations.push({ rule: 'destructive-item', file, line: lineOf(node), detail: label })
    }
  })
  return violations
}

/** `useSettingsSubview`'s URL keys: each one names a `search-params.ts` constant, never a literal. */
const SUBVIEW_KEYS = new Set(['idParam', 'createParam'])

function findSubviewKeyLiterals(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (!isCallExpression(node)) return
    const callee = unwrap(node.callee as Node)
    if (callee?.type !== 'Identifier' || callee.name !== 'useSettingsSubview') return
    const options = unwrap((node.arguments as Node[])[0])
    if (options?.type !== 'ObjectExpression') return
    for (const property of options.properties as Node[]) {
      if (property.type !== 'ObjectProperty') continue
      const key = propertyKeyName(property)
      const value = unwrap(property.value as Node)
      if (!key || !SUBVIEW_KEYS.has(key)) continue
      if (value?.type === 'StringLiteral' || value?.type === 'TemplateLiteral') {
        violations.push({ rule: 'subview-key-literal', file, line: lineOf(property), detail: key })
      }
    }
  })
  return violations
}

/** The one module that turns a `Blob` into a saved file. */
const BLOB_DOWNLOAD_HELPER = 'apps/sim/lib/uploads/client/download.ts'

/**
 * A file that makes an object URL and also points a download at something: an anchor's
 * `.download =` or a JSX `download` attribute. An object URL used only to preview (an `<img>`
 * source) is not counted.
 */
function findBlobDownloads(file: string, program: Node): Violation[] {
  let objectUrl: Node | undefined
  const downloads: Node[] = []
  walk(program, (node) => {
    if (
      isMemberExpression(node) &&
      !node.computed &&
      (node.object as Node).type === 'Identifier' &&
      (node.object as Node).name === 'URL' &&
      (node.property as Node).name === 'createObjectURL'
    ) {
      objectUrl ??= node
    } else if (node.type === 'AssignmentExpression') {
      const target = node.left as Node
      if (
        isMemberExpression(target) &&
        !target.computed &&
        (target.property as Node).name === 'download'
      ) {
        downloads.push(node)
      }
    } else if (node.type === 'JSXAttribute' && jsxAttributeName(node) === 'download') {
      downloads.push(node)
    }
  })
  if (!objectUrl) return []
  return downloads.map((node) => ({
    rule: 'blob-download',
    file,
    line: lineOf(node),
    detail: 'object URL download',
  }))
}

/** emcn's legacy field primitives, which the workflow canvas still draws; everywhere else is chips. */
const LEGACY_FIELDS = new Set(['Input', 'Textarea', 'Combobox'])
/** The workflow editor and its read-only preview: the only surfaces on the legacy fields. */
const CANVAS_MODULE =
  /^apps\/sim\/app\/workspace\/\[workspaceId\]\/w\/(?:\[workflowId\]|components\/preview)\//

function findLegacyFields(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const statement of program.body as Node[]) {
    if (statement.type !== 'ImportDeclaration' || stringValue(statement.source) !== '@sim/emcn') {
      continue
    }
    for (const specifier of statement.specifiers as Node[]) {
      if (specifier.type !== 'ImportSpecifier') continue
      const imported = (specifier.imported as Node).name as string | undefined
      if (imported && LEGACY_FIELDS.has(imported)) {
        violations.push({ rule: 'legacy-field', file, line: lineOf(specifier), detail: imported })
      }
    }
  }
  return violations
}

/** An `@sim/auth-ui` import bound under another name (`AuthButton as Chip`). */
function findAuthUiAliases(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const statement of program.body as Node[]) {
    if (statement.type !== 'ImportDeclaration') continue
    if (stringValue(statement.source) !== '@sim/auth-ui') continue
    for (const specifier of statement.specifiers as Node[]) {
      if (specifier.type !== 'ImportSpecifier') continue
      const imported = (specifier.imported as Node).name as string | undefined
      const local = (specifier.local as Node).name as string
      if (imported === undefined || imported === local) continue
      violations.push({
        rule: 'auth-ui-alias',
        file,
        line: lineOf(specifier),
        detail: `${imported} as ${local}`,
      })
    }
  }
  return violations
}

/** Unit, integration and live tests, plus fixtures: they bind real boundaries on purpose. */
function isTestFile(file: string): boolean {
  return /\.(?:test|spec|integration)\.tsx?$/.test(file) || file.includes('/__fixtures__/')
}

/** Every convention violation in one file; `file` is repo-relative with forward slashes. */
export function findViolations(file: string, source: string): Violation[] {
  if (!/^(?:apps|packages)\//.test(file) || !/\.tsx?$/.test(file) || file.endsWith('.d.ts')) {
    return []
  }
  const inSim = file.startsWith('apps/sim/')
  const test = isTestFile(file)
  const isApi = file.startsWith('apps/sim/app/api/') && !test
  // Cheap textual gates; each is a superset of what its rule can match, and the AST decides.
  const wantsRelative = inSim && !isContractCopy(file, source) && /['"`]\.\.?\//.test(source)
  const wantsTextSize = (inSim || STYLE_MODULE.test(file)) && !test && /text-\[\d/.test(source)
  const wantsStyle =
    (inSim || STYLE_MODULE.test(file)) &&
    !test &&
    file.endsWith('.tsx') &&
    /\bstyle\s*=\s*\{/.test(source)
  const wantsDb = isApi && source.includes('@sim/db')
  const wantsRoute = isApi && /(?:^|\/)route\.ts$/.test(file)
  const wantsLogTag =
    !test && source.includes('@sim/logger') && /\[(?:\$\{|['"`]\s*\+)|req(?:uest)?Id/i.test(source)
  const wantsLru = !test && source.includes('LRUCache')
  const wantsV2Response =
    isApi &&
    file.startsWith('apps/sim/app/api/v2/') &&
    file !== V2_RESPONSE_HELPERS &&
    source.includes('Response')
  const wantsReExport =
    inSim && !test && !isBarrel(file) && /\bexport\s*(?:type\s*)?(?:\*|\{)/.test(source)
  const wantsRouteAudit = isApi && source.includes('recordAudit')
  const wantsFanout = inSim && !test && /\buse(?:Suspense)?Queries\b/.test(source)
  // Components and hooks take too many declaration forms for a reliable text gate.
  const wantsInlineProps = inSim && !test
  const wantsEllipsis = UI_MODULE.test(file) && !test && source.includes('...')
  const uiModule = UI_MODULE.test(file) && !test
  const chromeModule = (uiModule || EMCN_MODULE.test(file)) && !test
  // The styling rules also read the extension and desktop shells, which draw on the same tokens.
  const styleModule = (uiModule || STYLE_MODULE.test(file)) && !test
  const wantsColour =
    styleModule &&
    /-\[[^\]]*(?:#|rgb|hsl|okl)|-(?:gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d/.test(
      source
    )
  const wantsSize = styleModule && /\bh-/.test(source) && /\bw-/.test(source)
  const wantsZIndex = styleModule && /\bfixed\b/.test(source) && /\bz-/.test(source)
  const wantsTitle =
    (chromeModule || styleModule) && file.endsWith('.tsx') && /\btitle=/.test(source)
  const wantsIconLabel =
    (chromeModule || styleModule) &&
    file.endsWith('.tsx') &&
    /\biconOnly\b|size=['"{]+icon/.test(source)
  const wantsToastHelper =
    inSim && !test && file !== ERROR_TOAST_HELPER && source.includes('getUserFacingErrorMessage')
  const wantsClipboard =
    inSim &&
    !test &&
    !file.startsWith('apps/sim/scripts/') &&
    source.includes('navigator.clipboard')
  const wantsCopy =
    (inSim && !test && !isApi && /\btoast(?:Error)?\b/.test(source)) ||
    (uiModule &&
      /Failed to |Could not |placeholder|Copied!|title|Select (?:an?|the) |No .+ found|will be|![\s'"`<]|[Ss]uccessfully|Are you sure|\bSee [a-z]|Go back|(?:Create|Add) new/.test(
        source
      ))
  const wantsClassTokens =
    styleModule && /hover-hover:group-hover|hover:|rounded-(?:[a-z]+-)?\[|shadow-\[/.test(source)
  const wantsParts =
    uiModule &&
    file.endsWith('.tsx') &&
    /<label\b|Tooltip\.Trigger|TooltipTrigger|<DropdownMenuContent/.test(source)
  const wantsLocale =
    uiModule && /toLocale(?:Date|Time)?String|Intl\.DateTimeFormat|['"]date-fns/.test(source)
  // Shared and shell UI may pass an explicit locale, but never format in the host's.
  const wantsHostLocale =
    !uiModule && (chromeModule || styleModule) && /toLocale(?:Date|Time)?String\(\s*\)/.test(source)
  const wantsSubviewKey = inSim && !test && source.includes('useSettingsSubview(')
  const wantsBlobDownload =
    inSim &&
    !test &&
    file !== BLOB_DOWNLOAD_HELPER &&
    source.includes('createObjectURL') &&
    /\bdownload\b/.test(source)
  const wantsLegacyField =
    (inSim || STYLE_MODULE.test(file)) &&
    !test &&
    !CANVAS_MODULE.test(file) &&
    /\b(?:Input|Textarea|Combobox)\b/.test(source) &&
    source.includes('@sim/emcn')
  const wantsAuthAlias = !test && source.includes('@sim/auth-ui') && /\bas\b/.test(source)
  const wantsDialog =
    ((inSim && !file.startsWith('apps/sim/scripts/')) || chromeModule) &&
    !test &&
    /\b(?:alert|confirm|prompt)\s*\(/.test(source)
  const wantsLoading = chromeModule && /animate-pulse|Skeleton|Loading/.test(source)
  const wantsModalError =
    uiModule &&
    file.endsWith('.tsx') &&
    /role=/.test(source) &&
    /Chip(?:Confirm)?Modal/.test(source)
  const wantsChipChrome = uiModule && file.endsWith('.tsx') && /<Chip(?:Link)?\b/.test(source)
  const wantsNativeControl = uiModule && file.endsWith('.tsx') && /<(?:select|input)\b/.test(source)
  const wantsHoverOpen =
    uiModule && file.endsWith('.tsx') && /on(?:Mouse|Pointer)(?:Enter|Over)=/.test(source)
  const wantsActionIcon = chromeModule && /\bicon|@sim\/emcn\/icons/.test(source)
  const wantsDestructive = chromeModule && /\b(?:Delete|Remove)\b/.test(source)
  if (!(
    wantsHostLocale ||
    wantsSubviewKey ||
    wantsBlobDownload ||
    wantsLegacyField ||
    wantsAuthAlias ||
    wantsDialog ||
    wantsLoading ||
    wantsModalError ||
    wantsChipChrome ||
    wantsNativeControl ||
    wantsHoverOpen ||
    wantsActionIcon ||
    wantsDestructive ||
    wantsRelative ||
    wantsTextSize ||
    wantsStyle ||
    wantsDb ||
    wantsRoute ||
    wantsLogTag ||
    wantsLru ||
    wantsV2Response ||
    wantsReExport ||
    wantsRouteAudit ||
    wantsFanout ||
    wantsInlineProps ||
    wantsEllipsis ||
    wantsColour ||
    wantsSize ||
    wantsZIndex ||
    wantsTitle ||
    wantsIconLabel ||
    wantsToastHelper ||
    wantsCopy ||
    wantsClipboard ||
    wantsClassTokens ||
    wantsParts ||
    wantsLocale
  )) {
    return []
  }

  const program = parseSource(file, source)
  return [
    ...(wantsRelative ? findRelativeImports(file, program) : []),
    ...(wantsTextSize ? findTextSizeLiterals(file, program) : []),
    ...(wantsStyle ? findStaticInlineStyles(file, program) : []),
    ...(wantsDb ? findApiDbImports(file, program) : []),
    ...(wantsRoute ? findBareRouteHandlers(file, program) : []),
    ...(wantsLogTag ? findLogMessageTags(file, source, program) : []),
    ...(wantsLru ? findUnboundedLruCaches(file, program) : []),
    ...(wantsV2Response ? findV2RawResponses(file, program) : []),
    ...(wantsReExport ? findNonBarrelReExports(file, program) : []),
    ...(wantsRouteAudit ? findRouteAudits(file, program) : []),
    ...(wantsFanout ? findWorkspaceQueryFanouts(file, program) : []),
    ...(wantsInlineProps ? findInlineProps(file, program) : []),
    ...(wantsEllipsis ? findAsciiEllipses(file, program) : []),
    ...(wantsColour ? findRawColours(file, program) : []),
    ...(wantsSize ? findSizePairs(file, program) : []),
    ...(wantsZIndex ? findOverlayZIndexes(file, program) : []),
    ...(wantsTitle ? findNativeTitles(file, program) : []),
    ...(wantsIconLabel ? findUnlabelledIconControls(file, program) : []),
    ...(wantsToastHelper ? findHandRolledErrorToasts(file, program) : []),
    ...(wantsCopy ? findUiCopy(file, program, uiModule) : []),
    ...(wantsClipboard ? findDirectClipboardWrites(file, program) : []),
    ...(wantsClassTokens ? findClassTokenRules(file, program) : []),
    ...(wantsParts ? findHandBuiltParts(file, program) : []),
    ...(wantsLocale ? findLocaleFormatting(file, program) : []),
    ...(wantsHostLocale ? findLocaleFormatting(file, program, { hostLocaleOnly: true }) : []),
    ...(wantsSubviewKey ? findSubviewKeyLiterals(file, program) : []),
    ...(wantsBlobDownload ? findBlobDownloads(file, program) : []),
    ...(wantsLegacyField ? findLegacyFields(file, program) : []),
    ...(wantsAuthAlias ? findAuthUiAliases(file, program) : []),
    ...(wantsDialog ? findNativeDialogs(file, program) : []),
    ...(wantsLoading ? findLoadingStates(file, program) : []),
    ...(wantsModalError ? findModalErrors(file, program) : []),
    ...(wantsChipChrome ? findChipChrome(file, program) : []),
    ...(wantsNativeControl ? findNativeControls(file, program) : []),
    ...(wantsHoverOpen ? findHoverOpens(file, program) : []),
    ...(wantsActionIcon ? findActionIcons(file, program) : []),
    ...(wantsDestructive ? findDestructiveItems(file, program) : []),
  ]
}

/** Files whose count rose past the baseline, and baselined files whose count fell below it. */
export function compareToBaseline(
  baseline: Baseline,
  current: CurrentCounts
): { raised: CountChange[]; dropped: CountChange[] } {
  const raised: CountChange[] = []
  const dropped: CountChange[] = []
  for (const rule of RULES) {
    const before = baseline[rule] ?? {}
    const after = current[rule]
    for (const [file, count] of Object.entries(after)) {
      const allowed = before[file] ?? 0
      if (count > allowed) raised.push({ rule, file, count, allowed })
    }
    for (const [file, allowed] of Object.entries(before)) {
      const count = after[file] ?? 0
      if (count < allowed) dropped.push({ rule, file, count, allowed })
    }
  }
  return { raised, dropped }
}

/**
 * The baseline `--update` writes: every tracked rule shrunk to the current counts, never raised.
 * `initRules` admits the current hits of rules the baseline has never tracked, and nothing else.
 */
export function nextBaseline(
  baseline: Baseline,
  current: CurrentCounts,
  initRules: readonly string[] = []
): { baseline: Baseline } | { errors: string[] } {
  for (const initRule of initRules) {
    if (!(RULES as readonly string[]).includes(initRule)) {
      return {
        errors: [`--init-rule ${initRule}: not a rule in this script (${RULES.join(', ')})`],
      }
    }
    if (baseline[initRule as Rule] !== undefined) {
      return {
        errors: [
          `--init-rule ${initRule}: the baseline already tracks this rule, so its debt can only shrink. Fix the new hits instead.`,
        ],
      }
    }
  }
  const errors: string[] = []
  const next: Baseline = {}
  for (const rule of RULES) {
    const before = initRules.includes(rule) ? current[rule] : baseline[rule]
    if (before === undefined) {
      if (Object.keys(current[rule]).length) {
        errors.push(
          `${rule} is not in the baseline. Admit its existing hits once with --update --init-rule ${rule}.`
        )
      }
      next[rule] = {}
      continue
    }
    const kept: Counts = {}
    for (const file of Object.keys(current[rule]).sort()) {
      const count = current[rule][file]
      const allowed = before[file] ?? 0
      if (count > allowed) {
        errors.push(
          `refused to raise ${rule} ${file}: ${count} (baseline ${allowed}); fix it instead`
        )
      }
      if (Math.min(count, allowed) > 0) kept[file] = Math.min(count, allowed)
    }
    next[rule] = kept
  }
  return errors.length ? { errors } : { baseline: next }
}

/** Tracked and untracked-but-not-ignored sources, so a new file is checked before it is staged. */
function sourceFiles(): string[] {
  const output = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', 'apps', 'packages'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
  return [...new Set(output.split('\0'))]
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith('.d.ts'))
    .filter((file) => existsSync(path.join(ROOT, file)))
    .sort()
}

function collect(): { counts: CurrentCounts; violations: Violation[] } {
  const counts = Object.fromEntries(RULES.map((rule) => [rule, {}])) as CurrentCounts
  const violations: Violation[] = []
  for (const file of sourceFiles()) {
    for (const violation of findViolations(file, readFileSync(path.join(ROOT, file), 'utf8'))) {
      violations.push(violation)
      counts[violation.rule][file] = (counts[violation.rule][file] ?? 0) + 1
    }
  }
  return { counts, violations }
}

function total(counts: Counts | undefined): number {
  return Object.values(counts ?? {}).reduce((sum, count) => sum + count, 0)
}

/** Every value given for a repeatable flag: `--init-rule a --init-rule b` → `['a', 'b']`. */
function argValues(flag: string): string[] {
  return process.argv.flatMap((arg, index) =>
    arg === flag && index + 1 < process.argv.length ? [process.argv[index + 1]] : []
  )
}

/**
 * The committed baseline. A missing file fails closed: restore it from git. `--update --init` is
 * the only way to create one, and it accepts every current hit.
 */
function readBaseline(current: CurrentCounts): Baseline {
  if (existsSync(BASELINE)) return JSON.parse(readFileSync(BASELINE, 'utf8')) as Baseline
  if (process.argv.includes('--update') && process.argv.includes('--init')) return current
  console.error(
    `✗ ${path.relative(ROOT, BASELINE)} is missing. Restore it from git; ` +
      'create a new one only with --update --init.'
  )
  process.exit(1)
}

function main(): void {
  const { counts: current, violations } = collect()
  const baseline = readBaseline(current)

  if (process.argv.includes('--update')) {
    const result = nextBaseline(baseline, current, argValues('--init-rule'))
    if ('errors' in result) {
      for (const error of result.errors) console.error(`✗ ${error}`)
      process.exit(1)
    }
    writeFileSync(BASELINE, `${JSON.stringify(result.baseline, null, 2)}\n`)
    console.log(
      `Wrote ${path.relative(ROOT, BASELINE)}: ${RULES.map(
        (rule) => `${rule} ${total(result.baseline[rule])}`
      ).join(', ')}`
    )
    process.exit(0)
  }

  const { raised, dropped } = compareToBaseline(baseline, current)
  for (const rule of RULES) {
    const raisedHere = raised.filter((change) => change.rule === rule)
    if (raisedHere.length) {
      console.error(`✗ ${rule}: ${raisedHere.length} file(s) gained hits`)
      for (const { file, count, allowed } of raisedHere) {
        console.error(`  ${file}: ${count} (baseline ${allowed})`)
        for (const violation of violations) {
          if (violation.rule === rule && violation.file === file) {
            console.error(`    ${file}:${violation.line} ${violation.detail}`)
          }
        }
      }
      console.error(`  ${HOW_TO_FIX[rule]}\n`)
    }
    const droppedHere = dropped.filter((change) => change.rule === rule)
    if (droppedHere.length) {
      console.error(`✗ ${rule}: ${droppedHere.length} file(s) dropped below the baseline`)
      for (const { file, count, allowed } of droppedHere) {
        console.error(`  ${file}: ${count} (baseline ${allowed})`)
      }
    }
  }

  if (raised.length || dropped.length) {
    if (dropped.length) {
      console.error(
        '\nCounts dropped — shrink the baseline so they cannot creep back: ' +
          'bun run scripts/check-source-conventions.ts --update'
      )
    }
    if (raised.length) console.error('\nNever raise the baseline to make a new hit pass.')
    if (raised.length && dropped.some((change) => change.count === 0)) {
      console.error(
        'If a regressed file is a baselined file you only moved (git mv), move its entry to the ' +
          `new path in ${path.relative(ROOT, BASELINE)}; its count may not grow.`
      )
    }
    process.exit(1)
  }

  console.log(
    `✓ source conventions (${RULES.map((rule) => `${rule} ${total(current[rule])}`).join(', ')} baselined)`
  )
}

if (import.meta.main) main()
