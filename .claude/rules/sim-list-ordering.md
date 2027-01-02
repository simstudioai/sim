---
description: List and menu ordering that mirrors the toolbar or settings nav, encoded once, with one separator before the destructive action
paths:
  - "apps/sim/app/**/*.tsx"
  - "apps/sim/ee/**/*.tsx"
  - "apps/sim/components/**/*.tsx"
---

# List & Menu Ordering

## The rule

A list mirrors the order of the surface where the user first sees the same items.

| The list | Mirrors |
| --- | --- |
| A non-resource row / root **context menu** (a canvas, a panel) | that surface's **toolbar**, left-to-right → top-to-bottom |
| Settings tab strip, recently-deleted tabs | the **settings nav**, top-down |
| A "New …" menu | the order those things appear once created |
| A resource row's context, `⋯` or selection menu | the one row order in `sim-styling.md` → The sanctioned forms ("One order for a row menu") |

Outside resource menus, a toolbar reading `Filter · Sort · Export · Delete` becomes a menu reading Filter, Sort, Export, Delete: never alphabetized, never grouped by implementation. A resource menu always ends with its rule and `Delete`.

Resource menus (`+` attach, `@` mention, resource-tab `+`) do not mirror the sidebar; they share `RESOURCE_MENU_ORDER` (below).

Platform-only entries (desktop **Browser** and **Terminal**) trail the shared set rather than interleaving, so the common prefix is identical on every platform.

## Grouping: a rule marks a change in what the action acts on

A `DropdownMenuSeparator` goes where the next group stops acting on the thing the user clicked:

| The group | Gets a rule before it |
| --- | --- |
| Acts on the clicked item (open, rename, duplicate, export, copy, edit, pin, run) | no — this is the body of the menu |
| Acts on **something else** — the page's filters or view, or a newly created sibling | yes |
| **Destroys or detaches** it (delete, leave, close, hide, remove) | yes |

So most row menus carry one rule, immediately before `Delete`; a menu that also filters the page or inserts siblings carries two; none carries more. Never band by verb ("navigation", "status", "edit", "copy"): every toolbar in the app is a flat chip row. A group of merely *disabled* items gets no rule. `MenuActionItems` draws the rule before `destructive` rows itself; any other rule is the row's `separatorBefore`.

```tsx
// ✗ Bad — four semantic bands the user meets nowhere else
Open in new tab │─── Export, Duplicate │─── Rename, Lock │─── Delete

// ✓ Good — one rule, where the menu stops acting on the workflow
Open in new tab, Export, Duplicate, Rename, Lock │─── Delete
```

The two-rule menus are the table row and column menus (a rule before `Insert row above` / `Insert column left`). A row menu never carries a page-wide command such as filtering by the row's workflow or clearing filters: the filter bar owns those. The **logs row menu** is `Open workflow, Copy link, Run again, Fix in chat │ Stop run`; a run's ID is copied from its detail panel.

**Exception: menus that emulate a native menu** keep its banding (`Cut · Copy · Paste │ Select all`): the text-editor menu (`editor-context-menu.tsx`), the terminal menu (`terminal-context-menu.tsx`), and the browser page menu (`browser-session.tsx`). Our own resource, row and action menus take the single rule.

**Both sides of every rule must be non-empty.** Build the separator's guard from the *exact* render conditions of the items around it:

```tsx
// ✗ Bad — `showLeave` alone, while the Leave item needs `showLeave && onLeave`:
//         a caller with a conditional onLeave renders a trailing rule.
{hasActionsAbove && (showLeave || showDelete) && <DropdownMenuSeparator />}

// ✓ Good — each term is the item's own condition, verbatim
const hasDestructiveSection = (showLeave && onLeave) || showDelete
{hasActionsAboveDestructive && hasDestructiveSection && <DropdownMenuSeparator />}
```

Never add a prop to move a rule; a menu that wants different grouping wants the standard grouping.

## Encode the order once

An order shared across surfaces is one constant that every surface sorts by, never a literal per menu. The resource families' is `RESOURCE_MENU_ORDER` with its comparator `byResourceMenuOrder` in `app/workspace/[workspaceId]/home/components/mothership-view/components/resource-registry/resource-registry.tsx`, consumed by `useAvailableResources` and `ResourceMenuSections`.

## Render kinds in one pass, not one phase per kind

Emitting all items of one *kind* and then all of another silently defeats the order constant:

```tsx
// ✗ Bad — two phases; the trees always pin to the top
<ResourceTreeSections sections={treeSections} />
{groups.filter((g) => !FOLDERED.has(g.type)).map(renderFlat)}

// ✓ Good — one ordered pass; each entry picks its own rendering
{[...entries].sort(byResourceMenuOrder).map((entry) =>
  sectionByType.has(entry.type) ? renderTree(entry) : renderFlat(entry)
)}
```

The same trap: "pinned, then the rest", "enabled, then disabled", "groups, then loose items".

## When order may diverge

Only for reasons the user can perceive:

- **Search/filter results** rank by match quality.
- **User-controlled ordering** (drag-to-reorder, manual `sortOrder`) wins over any canonical order.
- **Recency lists** ("Recent chats") order by time.
