---
description: List and menu ordering that mirrors the toolbar or settings nav, encoded once, with one separator before the destructive action
paths:
  - "apps/sim/app/**/*.tsx"
  - "apps/sim/ee/**/*.tsx"
  - "apps/sim/components/**/*.tsx"
---

# List and Menu Ordering

A list is a second presentation of a set the user has already seen; reordering it makes them re-read it every time.

- A list mirrors where the user first sees the same items: a context menu mirrors its toolbar (left-to-right becomes top-to-bottom), settings tabs mirror the settings nav, a "New…" menu mirrors the created order. Never alphabetize, group by implementation, or move destructive last unless the source surface does.
- Resource menus (`+` attach, `@` mention, resource-tab `+`) share `RESOURCE_MENU_ORDER` and `byResourceMenuOrder` from `app/workspace/[workspaceId]/home/components/mothership-view/components/resource-registry/resource-registry.tsx`. An order duplicated across surfaces drifts: export one constant and sort by it, never a second literal.
- Render kinds in one ordered pass. Emitting all submenu-backed items and then all flat ones (or pinned then rest, enabled then disabled, groups then loose items) silently defeats the order constant.
- Order may diverge only for reasons the user perceives: search ranking, user-controlled ordering, recency.

## Separators

- One `DropdownMenuSeparator` per change of target: before actions on something else (the page's filters or view, newly created siblings) and before destroy/detach (delete, leave, remove). Most row menus carry exactly one rule, before `Delete`. Never band by verb (navigation, edit, copy): every toolbar is a flat chip row, and verb bands put the same action in different groups depending on which siblings are visible. Disabled is not a group.
- The logs row menu leads with `Retry`/`Cancel Run`, the primary actions on a failure, with the rule beneath them.
- Menus emulating an OS menu (`editor-context-menu.tsx`, `terminal-context-menu.tsx`, `browser-session.tsx`) keep native clipboard banding (`Cut · Copy · Paste │ Select all`): same principle, mirror what the user already reads.
- Build each separator's guard from the exact render conditions of the items on both sides (`(showLeave && onLeave) || showDelete`, not `showLeave || showDelete`), or a dangling rule renders.
- Never add a prop to move a separator; a menu that wants different grouping wants the standard one.
